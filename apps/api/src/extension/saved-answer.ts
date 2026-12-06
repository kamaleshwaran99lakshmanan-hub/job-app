const STOP = new Set(['a', 'an', 'the', 'your', 'you', 'are', 'is', 'what', 'do', 'does', 'how', 'many', 'much', 'of', 'to', 'in', 'for', 'please', 'and', 'or', 'current', 'my']);
const SYNONYMS: Array<[RegExp, string]> = [
  [/\b(salary|compensation|pay|package|ctc)\b/g, 'ctc'],
  [/\bexpect\w*\b/g, 'expect'],
  [/\b(linkedin)\b/g, 'linkedin'],
  [/\b(website|portfolio|personal site)\b/g, 'portfolio'],
  [/\b(relocat\w*)\b/g, 'relocate'],
  [/\b(notice|joining)\b/g, 'notice'],
];

export function tokens(text: string): string[] {
  let t = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  for (const [re, to] of SYNONYMS) t = t.replace(re, to);
  return t.split(' ').filter((w) => w.length > 1 && !STOP.has(w));
}

/**
 * The saved answer whose key words all appear in the question ("notice_period" answers "What is your notice
 * period?"). The key with the most words wins, so "expected_ctc" beats "ctc". Null when nothing fits.
 */
export function pickSavedAnswer(question: string, saved: Record<string, string>): { key: string; answer: string } | null {
  const q = new Set(tokens(question));
  let best: { key: string; answer: string; size: number } | null = null;
  for (const [key, answer] of Object.entries(saved)) {
    if (!answer.trim()) continue;
    const kt = [...new Set(tokens(key))];
    if (kt.length === 0 || !kt.every((t) => q.has(t))) continue;
    if (!best || kt.length > best.size) best = { key, answer, size: kt.length };
  }
  return best ? { key: best.key, answer: best.answer } : null;
}
