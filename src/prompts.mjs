const names = { claude: 'Claude Code', codex: 'Codex' };
const questionTools = ['request_user_input', 'request_user_input_async'];

// Fall back to a content-free reminder for possible secrets, controls and oversized prompts.
// Pattern matching is a precaution. Only reminder mode keeps every question off the network.
function shareable(text) {
  return typeof text === 'string' && text.trim() && text.length <= 2700 &&
    !/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(text) &&
    !/password|passphrase|api[_ -]?key|private key|secret|access[_ -]?token|bearer |\b(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-)\S{8,}|\b\d{5,}:[\w-]{25,}/i.test(text);
}

function asQuestion(question) {
  const text = question?.question ?? question?.title;
  if (!shareable(text) || question.isSecret || question.is_secret) return null;
  const options = question.options ?? [];
  if (!Array.isArray(options) || options.length > 8) return null;
  const labels = [];
  const lines = [text];
  for (const option of options) {
    const label = typeof option === 'string' ? option : option?.label;
    const detail = option?.description;
    if (!shareable(label) || (detail && !shareable(detail))) return null;
    labels.push(label);
    lines.push(`• ${label}${detail ? ' — ' + detail : ''}`);
  }
  if (question.multiSelect) lines.push('Reply with your choices separated by commas.');
  const body = lines.join('\n');
  if (!shareable(body)) return null;
  return { text, body, choices: question.multiSelect ? [] : labels.filter(s => s.length <= 48) };
}

function feedback(answers) {
  return 'The user answered via Nudge. Use these answers to continue without asking again. ' +
    'This reply does not grant permissions.\n' + JSON.stringify(answers);
}

export function promptFor(tool, event) {
  if (!Object.hasOwn(names, tool) || !event) return null;
  const name = names[tool];
  const { hook_event_name: type, tool_name: action, tool_input: input } = event;
  const reminder = (kind) => ({ title: `${name} needs ${kind}` });
  if (type === 'Stop') {
    const message = event.last_assistant_message;
    if (event.stop_hook_active || typeof message !== 'string' || !/[?？]\s*$/u.test(message)) return null;
    const prompt = reminder('an answer');
    // Only share the last paragraph. Earlier paragraphs can contain build output.
    const text = message.trim().split(/\n\s*\n/).at(-1);
    if (shareable(message) && text.length <= 600 && !message.includes('```')) {
      prompt.questions = [{ body: text, text, choices: [] }];
      prompt.resolve = answers => ({ decision: 'block', reason: feedback(answers) });
    }
    return prompt;
  }
  if (tool === 'claude' && (type === 'Elicitation' ||
      (type === 'Notification' && event.notification_type === 'agent_needs_input'))) {
    return reminder('your input');
  }
  const isClaudeForm = tool === 'claude' && type === 'PermissionRequest' && action === 'AskUserQuestion';
  const isCodexForm = tool === 'codex' && type === 'PreToolUse' && questionTools.includes(action);
  if (!isClaudeForm && !isCodexForm) {
    if (type !== 'PermissionRequest') return null;
    return reminder(action === 'ExitPlanMode' ? 'a plan review' : 'permission');
  }

  const prompt = reminder('an answer');
  if (!Array.isArray(input?.questions) || !input.questions.length || input.questions.length > 4) return prompt;
  const questions = input.questions.map(asQuestion);
  if (questions.includes(null) || new Set(questions.map(q => q.text)).size !== questions.length) return prompt;
  prompt.questions = questions;
  prompt.resolve = answers => ({
    hookSpecificOutput: isClaudeForm ? {
      hookEventName: 'PermissionRequest',
      decision: { behavior: 'allow', updatedInput: { ...input, answers } },
    } : {
      // This hook cannot populate a native form. Return the reply as feedback on the intercepted call.
      hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: feedback(answers),
    },
  });
  return prompt;
}

export function customPrompt(text) {
  const question = asQuestion({ question: text });
  if (!question) throw new Error('Use a short question without secrets.');
  return { title: 'Your terminal needs an answer', questions: [question], resolve: answers => answers[text] };
}
