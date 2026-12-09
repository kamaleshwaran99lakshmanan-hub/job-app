import http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MockSite {
  url: string;
  submissions: Array<{ path: string; body: Record<string, string> }>;
  close: () => Promise<void>;
}

const page = (title: string, body: string) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;

const formFor = (id: string, extra = '') => `
<h1>Apply</h1>
<form method="post" enctype="multipart/form-data" action="/jobs/${id}/apply">
  <label for="fn">First name *</label><input id="fn" name="first_name" required>
  <label for="ln">Last name *</label><input id="ln" name="last_name" required>
  <label for="em">Email *</label><input id="em" name="email" type="email" required>
  <label for="ph">Phone</label><input id="ph" name="phone" type="tel">
  <label for="li">LinkedIn URL</label><input id="li" name="linkedin">
  <label for="np">Notice period</label><input id="np" name="notice">
  <label for="why">Why do you want to work here? *</label><textarea id="why" name="why" required></textarea>
  <fieldset><legend>Are you legally authorized to work in India? *</legend>
    <label><input type="radio" name="auth" value="yes" required> Yes</label>
    <label><input type="radio" name="auth" value="no"> No</label></fieldset>
  <label for="cv">Resume/CV *</label><input id="cv" type="file" name="resume" required>
  <label><input type="checkbox" name="consent" value="1" required> I agree to the privacy policy</label>
  ${extra}
  <button type="submit">Submit application</button>
</form>`;

export async function startMockSite(port = 0, onSubmit?: (path: string, body: Record<string, string>) => void): Promise<MockSite> {
  const submissions: MockSite['submissions'] = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const send = (html: string, status = 200) => {
      res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
    };
    if (req.method === 'POST') {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('latin1');
        const body: Record<string, string> = {};
        for (const m of raw.matchAll(/name="([^"]+)"(?:; filename="[^"]*")?\r\n(?:Content-Type:[^\r\n]*\r\n)?\r\n([^\r]*)/g)) body[m[1] as string] = m[2] as string;
        submissions.push({ path: url.pathname, body });
        onSubmit?.(url.pathname, body);
        send(page('Thanks', '<h1>Thank you for applying!</h1><p>Your application has been received.</p>'));
      });
      return;
    }
    switch (url.pathname) {
      case '/careers':
        return send(
          page(
            'Careers',
            `<nav><a href="/">Home</a><a href="/about">About us</a><a href="/privacy">Privacy policy</a></nav>
             <h1>Open roles</h1>
             <ul>
               <li><a href="/jobs/1">Front-end Engineer - Bengaluru</a></li>
               <li><a href="/jobs/2">Senior Backend Engineer</a></li>
               <li><a href="/jobs/3">Data Analyst</a></li>
               <li><a href="/jobs/4">Frontend Developer Intern</a></li>
             </ul>`,
          ),
        );
      case '/jobs/1':
        return send(page('Front-end Engineer', '<h1>Front-end Engineer</h1><p>Build UI.</p><a href="/jobs/1/apply">Apply now</a>'));
      case '/jobs/1/apply':
        return send(page('Apply', formFor('1')));
      case '/jobs/4':
        return send(page('Frontend Developer Intern', '<h1>Frontend Developer Intern</h1><a href="/jobs/4/apply">Apply</a>'));
      case '/jobs/4/apply':
        return send(page('Apply', formFor('4', '<div class="g-recaptcha" data-sitekey="test"></div>')));
      default:
        return send(page('Not found', 'nope'), 404);
    }
  });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  const bound = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${bound}`, submissions, close: () => new Promise((r) => server.close(() => r())) };
}

/** A stand-in for Ollama: answers the form questions it is sent, like a well-behaved local model. */
export async function startFakeLlm(): Promise<{ baseUrl: string; calls: string[]; close: () => Promise<void> }> {
  const calls: string[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (req.url?.endsWith('/api/tags')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ models: [{ name: 'qwen3:8b' }] }));
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { messages: Array<{ content: string }> };
      const user = JSON.parse(body.messages[1]?.content ?? '{}') as { questions?: Array<{ id: number; label: string; options?: string[] }> };
      calls.push(body.messages[1]?.content ?? '');
      const answers = (user.questions ?? []).map((q) => ({
        id: q.id,
        answer: /why/i.test(q.label) ? 'I like building accessible interfaces and have shipped a React project.' : /authorized/i.test(q.label) ? 'Yes' : null,
      }));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ answers }) } }] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return { baseUrl: `http://127.0.0.1:${port}/v1`, calls, close: () => new Promise((r) => server.close(() => r())) };
}
