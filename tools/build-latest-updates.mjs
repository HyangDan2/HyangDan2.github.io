#!/usr/bin/env node
/**
 * Web-HQ · 06 / Latest Updates — snapshot builder
 *
 * Writes data/latest-updates.json: the last 28 days of public commit activity
 * for @HyangDan2 plus the newest commits on distinct repositories. public
 * repositories only — anything private is dropped before it reaches the file.
 *
 * Where the commits come from: every branch of every public repository that was
 * pushed to inside the window, not only the default branch. The search API
 * (author:USER) only indexes the default branch, so work sitting on feat/*,
 * bugfix or beta branches — and commits made as `HD2 <chunxiang2022@gmail.com>`,
 * an identity the account does not claim — never reached the page. Here each
 * repository is walked as: branches → commits per branch (since the window
 * start) → de-duplicated by SHA and filtered to the user's own identities.
 *
 * Request budget: one call for the repository list, one per repository for its
 * branches, one per distinct branch head for its commits, so a full run stays
 * around 150–250 calls — inside the 1,000/hour that GITHUB_TOKEN allows — and
 * finishes in under a minute with a little concurrency.
 *
 * Run:  node tools/build-latest-updates.mjs        (GITHUB_TOKEN optional)
 * The page also refreshes itself in the browser from the public events API;
 * this snapshot is what every visitor sees before (or instead of) that call.
 */
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const USER = 'HyangDan2';
const DAYS = 28;
const STREAM = 5;
const TZ = 'Asia/Seoul';
const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'data', 'latest-updates.json');

const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';

// How many calls run at once. The REST API is happy with more; a handful keeps
// a run short without tripping secondary rate limits on a burst of branches.
const CONCURRENCY = 6;
// A single branch carrying more than 800 commits in 28 days is unusual enough
// to stop there and mark the snapshot truncated instead of paging forever.
const COMMIT_PAGE_MAX = 8;
const BRANCH_PAGE_MAX = 5;
const REPO_PAGE_MAX = 5;

/* The commits that belong on the page: the account itself, plus the identities
 * its tooling commits under. `HD2 <chunxiang2022@gmail.com>` is not a verified
 * address on the account, so the API reports `author: null` for those commits —
 * matching on the name/address is the only way to see them. Bots are left out. */
const AUTHOR_LOGINS = new Set(['hyangdan2']);
const AUTHOR_EMAILS = new Set([
    'chunxiang2022@gmail.com',
    'hyperdimensionaldesignlab@gmail.com',
    'hd2lab.no.reply@gmail.com',
    'jhshim1988@gmail.com',
]);
const AUTHOR_NAMES = new Set(['hyangdan2', 'hd2', '심재혁', 'jaehyuk shim']);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const api = async (path, attempt = 0) => {
    let res;
    try {
        res = await fetch(`https://api.github.com${path}`, {
            headers: {
                Accept: 'application/vnd.github+json',
                'X-GitHub-Api-Version': '2022-11-28',
                'User-Agent': 'hd2lab-webhq-snapshot',
                ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
            },
        });
    } catch (error) {
        // A dropped connection on a 200-call run should not lose the snapshot.
        if (attempt >= 3) throw new Error(`${path} → ${error.message}`);
        await sleep(1000 * (attempt + 1));
        return api(path, attempt + 1);
    }
    if (res.status === 403 || res.status === 429) {
        const remaining = res.headers.get('x-ratelimit-remaining');
        const reset = Number(res.headers.get('x-ratelimit-reset') || 0) * 1000;
        if (attempt >= 4) throw new Error(`${path} → ${res.status} ${res.statusText}`);
        // Out of quota: wait for the window to turn over (never longer than a
        // minute so a stuck reset header cannot hang the job). A secondary
        // limit answers the same way without the header — back off instead.
        const wait = remaining === '0'
            ? Math.min(Math.max(reset - Date.now(), 1000) + 1000, 65000)
            : Math.min(2000 * 2 ** attempt, 30000);
        await sleep(wait);
        return api(path, attempt + 1);
    }
    // 409: the repository has no commits yet. 404: the branch or repository
    // went away between the two calls. Neither is worth failing a run over.
    if (res.status === 404 || res.status === 409) return null;
    if (!res.ok) throw new Error(`${path} → ${res.status} ${res.statusText}`);
    return res.json();
};

// Run jobs with a fixed number in flight, keeping the input order.
const mapLimit = async (items, limit, worker) => {
    const out = new Array(items.length);
    let next = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) {
            const index = next;
            next += 1;
            out[index] = await worker(items[index], index);
        }
    });
    await Promise.all(runners);
    return out;
};

// A date in the site's timezone (Asia/Seoul), as YYYY-MM-DD.
const dayInTz = (value) => {
    const d = value instanceof Date ? value : new Date(value);
    return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
};
const shiftDays = (day, delta) => {
    const [y, m, d] = day.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d) + delta * 864e5);
    return t.toISOString().slice(0, 10);
};

/* ---------- collection ---------- */

// Public repositories pushed to inside the window, newest push first.
const listPublicRepos = async (sinceMs) => {
    const repos = [];
    for (let page = 1; page <= REPO_PAGE_MAX; page += 1) {
        const data = await api(`/users/${USER}/repos?type=owner&sort=pushed&per_page=100&page=${page}`);
        if (!Array.isArray(data) || !data.length) break;
        repos.push(...data);
        // Sorted by push date, so the first repository older than the window
        // ends the list; the rest cannot be inside it either.
        if (data.some((repo) => Date.parse(repo.pushed_at || 0) < sinceMs)) break;
        if (data.length < 100) break;
    }
    return repos.filter((repo) => repo.private === false && Date.parse(repo.pushed_at || 0) >= sinceMs);
};

const listBranches = async (fullName) => {
    const branches = [];
    for (let page = 1; page <= BRANCH_PAGE_MAX; page += 1) {
        const data = await api(`/repos/${fullName}/branches?per_page=100&page=${page}`);
        if (!Array.isArray(data) || !data.length) break;
        branches.push(...data);
        if (data.length < 100) break;
    }
    return branches;
};

// Every commit on one branch, back to the window start, newest first.
const listBranchCommits = async (fullName, branch, sinceIso) => {
    const items = [];
    for (let page = 1; page <= COMMIT_PAGE_MAX; page += 1) {
        const data = await api(
            `/repos/${fullName}/commits?sha=${encodeURIComponent(branch)}` +
            `&since=${encodeURIComponent(sinceIso)}&per_page=100&page=${page}`
        );
        if (!Array.isArray(data) || !data.length) return { items, truncated: false };
        items.push(...data);
        if (data.length < 100) return { items, truncated: false };
    }
    return { items, truncated: true };
};

/* ---------- shaping ---------- */

const cleanMessage = (message) =>
    (message || '').split('\n')[0].replace(/\s*\(#\d+\)\s*$/, '').trim();

const isMine = (commit) => {
    const author = commit?.commit?.author || {};
    const committer = commit?.commit?.committer || {};
    const login = (commit?.author?.login || '').toLowerCase();
    if (login && AUTHOR_LOGINS.has(login)) return true;
    if (commit?.author?.type === 'Bot' || committer.type === 'Bot') return false;
    const emails = [author.email, committer.email].filter(Boolean).map((e) => e.toLowerCase());
    if (emails.some((email) => AUTHOR_EMAILS.has(email))) return true;
    const names = [author.name, committer.name].filter(Boolean).map((n) => n.trim().toLowerCase());
    return names.some((name) => AUTHOR_NAMES.has(name));
};

const toCommit = (item, repoName, repoFull) => {
    const date = item?.commit?.author?.date || item?.commit?.committer?.date || '';
    if (!item?.sha || !date) return null;
    return {
        sha: item.sha,
        short: item.sha.slice(0, 7),
        repo: repoName,
        repo_full: repoFull,
        message: cleanMessage(item.commit?.message),
        date,
        url: item.html_url || `https://github.com/${repoFull}/commit/${item.sha}`,
    };
};

const main = async () => {
    const today = dayInTz(new Date());
    const start = shiftDays(today, -(DAYS - 1));
    const sinceIso = `${start}T00:00:00+09:00`;
    const sinceMs = Date.parse(sinceIso);

    const repos = await listPublicRepos(sinceMs);
    if (!repos.length) throw new Error('No public repository pushed inside the window — refusing to write an empty snapshot.');
    console.log(`${repos.length} public repositories pushed since ${start}`);

    // One entry per repository, and one per distinct branch head inside it: two
    // branches on the same commit carry the same history, so one call covers both.
    const repoBranches = await mapLimit(repos, CONCURRENCY, async (repo) => ({
        repo,
        branches: await listBranches(repo.full_name),
    }));

    const jobs = [];
    for (const { repo, branches } of repoBranches) {
        const heads = new Map(); // head sha → branch name that we will read
        for (const branch of branches) {
            const head = branch?.commit?.sha;
            if (!head || heads.has(head)) continue;
            heads.set(head, branch.name);
        }
        for (const branchName of heads.values()) {
            jobs.push({ repo, branch: branchName });
        }
    }

    const results = await mapLimit(jobs, CONCURRENCY, async ({ repo, branch }) => {
        const { items, truncated } = await listBranchCommits(repo.full_name, branch, sinceIso);
        return { repo, branch, items, truncated };
    });

    // One commit can sit on many branches (and on a fork), so key by SHA.
    const bySha = new Map();
    let truncated = false;
    for (const { repo, branch, items, truncated: cut } of results) {
        if (cut) truncated = true;
        for (const item of items) {
            if (!item?.sha) continue;
            if (bySha.has(item.sha)) continue;
            if (!isMine(item)) continue;
            const commit = toCommit(item, repo.name, repo.full_name);
            if (!commit) continue;
            bySha.set(item.sha, commit);
        }
        if (items.length) console.log(`  ${repo.name} · ${branch} · ${items.length}`);
    }

    // `since` filters on the commit date, but a rebuilt commit can still carry
    // an older author date; keep only what lands inside the window.
    const commits = [...bySha.values()]
        .filter((commit) => Date.parse(commit.date) >= sinceMs)
        .sort((a, b) => (a.date < b.date ? 1 : -1));
    if (!commits.length) throw new Error('No commits collected — refusing to write an empty snapshot.');

    const perDay = new Map();
    for (const commit of commits) {
        const day = dayInTz(commit.date);
        perDay.set(day, (perDay.get(day) ?? 0) + 1);
    }
    const days = Array.from({ length: DAYS }, (_, i) => {
        const date = shiftDays(start, i);
        return { date, count: perDay.get(date) ?? 0 };
    });

    // One row per repository keeps the stream readable when a run of commits
    // lands on the same repo; the newest commit of each repo is the one shown.
    const stream = [];
    const seen = new Set();
    for (const commit of commits) {
        if (seen.has(commit.repo_full) && commits.length >= STREAM * 2) continue;
        seen.add(commit.repo_full);
        stream.push(commit);
        if (stream.length === STREAM) break;
    }

    const snapshot = {
        user: USER,
        generated_at: new Date().toISOString(),
        timezone: TZ,
        window: { start, end: today, days: DAYS },
        total_commits: days.reduce((sum, d) => sum + d.count, 0),
        active_repos: new Set(commits.map((c) => c.repo_full)).size,
        repositories: [...new Set(commits.map((c) => c.repo_full))].sort(),
        truncated,
        days,
        commits: stream.map(({ sha, short, repo, repo_full, message, date, url }) => ({
            sha, short, repo, repo_full, message, date, url,
        })),
    };

    // A run that fell far short of the file it replaces is a failed collection,
    // not a quiet week: keep the previous snapshot rather than shrink the page.
    let previous = null;
    try {
        previous = JSON.parse(await readFile(OUT, 'utf8'));
    } catch (error) {
        previous = null;
    }
    if (previous && previous.total_commits > 0 && snapshot.total_commits < previous.total_commits * 0.5) {
        throw new Error(
            `Collected ${snapshot.total_commits} commits against ${previous.total_commits} in the current snapshot — ` +
            'leaving the previous file in place.'
        );
    }

    await mkdir(dirname(OUT), { recursive: true });
    await writeFile(OUT, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
    const recent = days.slice(-2).map((d) => `${d.date}:${d.count}`).join(' ');
    console.log(
        `latest-updates.json · ${snapshot.total_commits} commits · ${snapshot.active_repos} repos · ` +
        `${jobs.length} branch heads · window ${start} → ${today} · ${recent}`
    );
};

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
