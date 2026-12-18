import assert from 'node:assert/strict';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

type ApiResult<T> = { response: Response; value: T; cookie: string | null };
type SafeAccount = { id: string; email: string; display_name: string; role: 'student' | 'mentor' | 'club_admin'; club_id: string | null };

async function unusedPort() {
  const server = createServer();
  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Could not reserve an application test port.');
  const port = address.port;
  await new Promise<void>((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()));
  return port;
}

async function waitForServer(url: string, child: ChildProcessWithoutNullStreams, output: () => string) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Local test server exited early. ${output()}`);
    try {
      const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(800) });
      if (response.ok) return;
    } catch { /* The server may still be starting. */ }
    await new Promise(resolveDelay => setTimeout(resolveDelay, 250));
  }
  throw new Error(`Local test server did not become ready. ${output()}`);
}

async function callApi<T>(url: string, path: string, options: { method?: string; body?: unknown; cookie?: string } = {}): Promise<ApiResult<T>> {
  const response = await fetch(`${url}${path}`, {
    method: options.method ?? 'GET',
    headers: {
      ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(options.cookie ? { cookie: options.cookie } : {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const value = await response.json() as T;
  const cookie = response.headers.get('set-cookie')?.split(';', 1)[0] ?? options.cookie ?? null;
  return { response, value, cookie };
}

test('local accounts, club roles, rubric grades and learner persistence work end to end', async () => {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'verdict-support-api-'));
  const port = await unusedPort();
  const url = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(port), VERDICT_DATA_DIR: dataDirectory },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', chunk => { output += String(chunk); });
  child.stderr.on('data', chunk => { output += String(chunk); });

  try {
    await waitForServer(url, child, () => output);

    const adminSignup = await callApi<{ user: SafeAccount }>(url, '/api/auth/signup', {
      method: 'POST', body: { display_name: 'Test Organiser', email: 'organiser@example.test', password: 'TestOnly-Password-2026', club_name: 'Test Debate Club' },
    });
    assert.equal(adminSignup.response.status, 201);
    assert.equal(adminSignup.value.user.role, 'club_admin');
    assert.match(adminSignup.cookie || '', /^verdict_local_session=/);
    const adminCookie = adminSignup.cookie!;

    const studentInviteResult = await callApi<{ code: string }>(url, '/api/club/invitations', { method: 'POST', body: { role: 'student' }, cookie: adminCookie });
    const mentorInviteResult = await callApi<{ code: string }>(url, '/api/club/invitations', { method: 'POST', body: { role: 'mentor' }, cookie: adminCookie });
    assert.equal(studentInviteResult.response.status, 201);
    assert.equal(mentorInviteResult.response.status, 201);

    const studentSignup = await callApi<{ user: SafeAccount }>(url, '/api/auth/signup', {
      method: 'POST', body: { display_name: 'Test Student', email: 'student@example.test', password: 'TestOnly-Password-2026', invite_code: studentInviteResult.value.code },
    });
    const mentorSignup = await callApi<{ user: SafeAccount }>(url, '/api/auth/signup', {
      method: 'POST', body: { display_name: 'Test Mentor', email: 'mentor@example.test', password: 'TestOnly-Password-2026', invite_code: mentorInviteResult.value.code },
    });
    assert.equal(studentSignup.response.status, 201);
    assert.equal(studentSignup.value.user.role, 'student');
    assert.equal(mentorSignup.response.status, 201);
    assert.equal(mentorSignup.value.user.role, 'mentor');

    const wrongRoleLogin = await callApi<{ error: string }>(url, '/api/auth/login', {
      method: 'POST', body: { email: 'student@example.test', password: 'TestOnly-Password-2026', role: 'mentor' },
    });
    assert.equal(wrongRoleLogin.response.status, 403);
    const studentLogin = await callApi<{ user: SafeAccount }>(url, '/api/auth/login', {
      method: 'POST', body: { email: 'student@example.test', password: 'TestOnly-Password-2026', role: 'student' },
    });
    assert.equal(studentLogin.response.status, 200);
    assert.equal(studentLogin.value.user.id, studentSignup.value.user.id);

    const reusedInvite = await callApi<{ error: string }>(url, '/api/auth/signup', {
      method: 'POST', body: { display_name: 'Another Student', email: 'another@example.test', password: 'TestOnly-Password-2026', invite_code: studentInviteResult.value.code },
    });
    assert.equal(reusedInvite.response.status, 400);

    const criterion = await callApi<{ id: string }>(url, '/api/club/criteria', {
      method: 'POST', body: { title: 'Evidence supports the claim', description: 'Uses relevant evidence and explains how it supports the argument.', skill_id: 'skill-evidence' }, cookie: adminCookie,
    });
    assert.equal(criterion.response.status, 201);
    const assignment = await callApi<{ mentor_id: string }>(url, '/api/club/assignments', {
      method: 'POST', body: { mentor_id: mentorSignup.value.user.id, student_id: studentSignup.value.user.id }, cookie: adminCookie,
    });
    assert.equal(assignment.response.status, 201);

    const studentCookie = studentLogin.cookie!;
    const mentorCookie = mentorSignup.cookie!;
    const debate = await callApi<{ id: string }>(url, '/api/student/debates', {
      method: 'POST', body: { motion: 'This House would make public transport free for everyone.', debated_on: '2026-11-20', format: 'Classroom practice' }, cookie: studentCookie,
    });
    const goal = await callApi<{ id: string }>(url, '/api/student/goals', {
      method: 'POST', body: { title: 'Explain how my evidence supports my claim', skill_id: 'skill-evidence', reason: 'I want my evidence to do clear work.' }, cookie: studentCookie,
    });
    assert.equal(debate.response.status, 201);
    assert.equal(goal.response.status, 201);

    const mentorWorkspace = await callApi<{ students: { id: string }[]; debates: { id: string }[]; goals: { id: string }[]; criteria: { id: string }[] }>(url, '/api/mentor/workspace', { cookie: mentorCookie });
    assert.deepEqual(mentorWorkspace.value.students.map(student => student.id), [studentSignup.value.user.id]);
    assert.equal(mentorWorkspace.value.debates[0].id, debate.value.id);
    assert.equal(mentorWorkspace.value.goals[0].id, goal.value.id);
    assert.equal(mentorWorkspace.value.criteria[0].id, criterion.value.id);

    const feedback = await callApi<{ id: string }>(url, '/api/mentor/feedback', {
      method: 'POST', body: { student_id: studentSignup.value.user.id, strength: 'Used a current statistic.', development_area: 'Compare the impact between groups.', next_step: 'Weigh one benefit against one trade-off.' }, cookie: mentorCookie,
    });
    const grade = await callApi<{ score: number }>(url, '/api/mentor/grades', {
      method: 'POST', body: { student_id: studentSignup.value.user.id, criterion_id: criterion.value.id, score: 4, evidence: 'Linked the transport statistic to access and explained who would benefit.' }, cookie: mentorCookie,
    });
    assert.equal(feedback.response.status, 201);
    assert.equal(grade.response.status, 201);

    const studentWorkspace = await callApi<{ debates: { id: string }[]; goals: { id: string }[]; mentorFeedback: { id: string }[]; grades: { score: number; criterion_title: string }[]; observations: { source: string; skill_id: string }[] }>(url, '/api/student/workspace', { cookie: studentCookie });
    assert.equal(studentWorkspace.value.debates[0].id, debate.value.id);
    assert.equal(studentWorkspace.value.goals[0].id, goal.value.id);
    assert.equal(studentWorkspace.value.mentorFeedback[0].id, feedback.value.id);
    assert.equal(studentWorkspace.value.grades[0].score, 4);
    assert.equal(studentWorkspace.value.grades[0].criterion_title, 'Evidence supports the claim');
    assert.equal(studentWorkspace.value.observations[0].source, 'mentor');
    assert.equal(studentWorkspace.value.observations[0].skill_id, 'skill-evidence');

    const forbidden = await callApi<{ error: string }>(url, '/api/mentor/workspace', { cookie: studentCookie });
    assert.equal(forbidden.response.status, 403);
    const signedOut = await callApi<{ user: SafeAccount | null }>(url, '/api/auth/session', { cookie: studentCookie });
    await callApi(url, '/api/auth/logout', { method: 'POST', cookie: studentCookie });
    const signedOutCheck = await callApi<{ user: SafeAccount | null }>(url, '/api/auth/session', { cookie: signedOut.cookie! });
    assert.equal(signedOutCheck.value.user, null);
  } finally {
    child.kill('SIGTERM');
    await Promise.race([once(child, 'exit'), new Promise(resolveDelay => setTimeout(resolveDelay, 3000))]);
    const testRoot = resolve(tmpdir());
    if (resolve(dataDirectory).startsWith(`${testRoot}/`) || resolve(dataDirectory).startsWith(`${testRoot}\\`)) {
      rmSync(dataDirectory, { recursive: true, force: true });
    }
  }
});
