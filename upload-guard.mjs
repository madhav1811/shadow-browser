// Runs before every tool call of an upload (a Claude Code PreToolUse hook).
// Lets a call through only if it is in the plan, word for word, and only once.
// Usage: node upload-guard.mjs <plan.json>

import { mkdirSync, readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

function answer(permissionDecision, permissionDecisionReason) {
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, permissionDecisionReason } }));
  process.exit(0);
}

try {
  const plan = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const call = JSON.parse(readFileSync(0, 'utf8'));
  const index = plan.findIndex((p) => p.tool === call.tool_name && isDeepStrictEqual(p.input, call.tool_input));
  if (index < 0) answer('deny', 'Not in the plan. Use exactly the tool and input you were given.');
  try {
    mkdirSync(`${process.argv[2]}.used-${index}`); // fails if it was made before
  } catch {
    answer('deny', 'This call was already made. Do not repeat it.');
  }
  answer('allow', 'In the plan.');
} catch {
  answer('deny', 'The plan could not be checked.');
}
