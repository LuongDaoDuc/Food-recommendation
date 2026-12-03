// How many requests sent to the real ML service at the same moment are refused (chapter 84).
// A 6-meal plan sends 6 at once; several users together send more.
// Every request uses its own connection, so the result does not depend on keep-alive.
// repo root: node Backend/scripts/ml-burst-check.mjs Report/report_assets/<new file>.json
import { existsSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';

const output = process.argv[2];
if (!output || existsSync(output)) throw new Error('Give the path of a new output file.');
const ROUNDS = { 3: 10, 5: 10, 6: 20, 12: 5, 30: 3 };
const SLOTS = [['breakfast'], ['main_dish', 'soup', 'salad'], ['appetizer', 'side_dish', 'salad', 'dessert']];

/** One request like those of a meal plan; resolves to "200" or the error code. */
const send = (n) => new Promise((resolve) => {
  const body = JSON.stringify({
    categories: SLOTS[n % SLOTS.length], targetCaloriesPerMeal: 300 + 10 * n, strict: true, limit: 200,
  });
  const req = request({
    host: '127.0.0.1', port: 8001, method: 'POST', path: '/recommendations/profile', agent: false, timeout: 120_000,
    headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
  }, (res) => {
    res.resume();
    res.on('end', () => resolve(String(res.statusCode)));
    res.on('error', (error) => resolve(error.code ?? 'response_error'));
  });
  req.on('timeout', () => req.destroy(Object.assign(new Error('timeout'), { code: 'TIMEOUT' })));
  req.on('error', (error) => resolve(error.code ?? error.message));
  req.end(body);
});

const rows = [];
for (const [parallel, rounds] of Object.entries(ROUNDS)) {
  const results = {};
  let roundsWithFailure = 0;
  let maxMs = 0;
  for (let round = 0; round < rounds; round += 1) {
    const started = Date.now();
    const answers = await Promise.all(Array.from({ length: Number(parallel) }, (_, n) => send(n)));
    maxMs = Math.max(maxMs, Date.now() - started);
    for (const answer of answers) results[answer] = (results[answer] ?? 0) + 1;
    if (answers.some((answer) => answer !== '200')) roundsWithFailure += 1;
  }
  rows.push({ parallel: Number(parallel), rounds, requests: parallel * rounds, results, roundsWithFailure, slowestRoundMs: maxMs });
  console.log(JSON.stringify(rows.at(-1)));
}
writeFileSync(output, JSON.stringify({ generatedUtc: new Date().toISOString(), rows }, null, 2));
