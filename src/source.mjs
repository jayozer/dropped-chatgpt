import http from 'node:http';
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { load } from 'cheerio';

export function publicAddress(address) {
  try {
    let parsed = ipaddr.parse(address);
    if (parsed.kind() === 'ipv6' && parsed.isIPv4MappedAddress()) parsed = parsed.toIPv4Address();
    return parsed.range() === 'unicast';
  } catch {
    return false;
  }
}
async function getPage(address, remaining = 4) {
  const url = new URL(address);
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    (url.port && !['80', '443'].includes(url.port))
  )
    throw new Error('Only public HTTP(S) source pages are supported.');
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const ips = isIP(hostname)
    ? [{ address: hostname, family: isIP(hostname) }]
    : await lookup(hostname, { all: true });
  if (!ips.length || !ips.every((record) => publicAddress(record.address)))
    throw new Error('This URL is outside the public web.');
  const ip = ips[0];
  const transport = url.protocol === 'https:' ? https : http;
  // Pin the checked address for this request; validate every redirect independently.
  const response = await new Promise((resolve, reject) => {
    const req = transport.get(
      url,
      {
        agent: false,
        autoSelectFamily: false,
        lookup: (_name, opts, cb) => (opts.all ? cb(null, [ip]) : cb(null, ip.address, ip.family)),
        signal: AbortSignal.timeout(9000),
        headers: { accept: 'text/html,text/plain,application/xhtml+xml', 'user-agent': 'Dropped/1.0' },
      },
      resolve,
    );
    req.on('error', reject);
  });
  if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
    const next = response.headers.location;
    response.destroy();
    if (!remaining || !next) throw new Error('Could not follow the source redirect.');
    return getPage(new URL(next, url).href, remaining - 1);
  }
  const type = (response.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (
    response.statusCode !== 200 ||
    !['text/html', 'text/plain', 'application/xhtml+xml', 'text/markdown'].includes(type)
  ) {
    response.destroy();
    throw new Error(
      'Full text unavailable. The link stays saved; you can paste an excerpt and identify it as supplied text.',
    );
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of response) {
    length += chunk.length;
    if (length > 2_000_000) {
      response.destroy();
      throw new Error('Source too large to read. Paste the relevant excerpt.');
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!type.includes('html')) return { text: raw.trim().slice(0, 200000), title: '' };
  const $ = load(raw);
  const title = $('title').first().text().trim().slice(0, 240);
  $('script,style,noscript,template,nav,header,footer,aside,[hidden]').remove();
  $('br').replaceWith('\n');
  $('p,div,section,li,h1,h2,h3,h4,pre').append('\n');
  const primary = $('article').first().length
    ? $('article').first()
    : $('main').first().length
      ? $('main').first()
      : $('body');
  return {
    text: primary
      .text()
      .replace(/[^\S\n]+/g, ' ')
      .replace(/\n\s*\n+/g, '\n')
      .trim()
      .slice(0, 200000),
    title,
  };
}

const canonicalPost = /^https:\/\/x\.com\/i\/web\/status\/(\d+)$/;

export function parseXEmbed(payload, id) {
  const resource = new URL(payload.url);
  if (
    resource.protocol !== 'https:' ||
    !['x.com', 'twitter.com'].includes(resource.hostname) ||
    !new RegExp('^/(?:i/web|[A-Za-z0-9_]+)/status/' + id + '/?$').test(resource.pathname)
  ) {
    throw new Error('X returned a different post. The saved source was preserved.');
  }
  const $ = load(typeof payload.html === 'string' ? payload.html : '');
  const post = $('blockquote.twitter-tweet > p').first();
  post.find('br').replaceWith('\n');
  const text = post.text().trim();
  if (!text) throw new Error('The public X embed has no readable excerpt.');
  const firstLine = text.split('\n')[0];
  return { text, title: firstLine.slice(0, 180), source: 'x_embed' };
}

export async function readPublicSource(address) {
  const post = canonicalPost.exec(address);
  if (!post) return getPage(address);
  const endpoint = new URL('https://publish.x.com/oembed');
  endpoint.search = new URLSearchParams({
    url: 'https://x.com/i/status/' + post[1],
    omit_script: 'true',
    hide_thread: 'true',
    dnt: 'true',
  }).toString();
  const response = await fetch(endpoint, {
    redirect: 'error',
    signal: AbortSignal.timeout(9000),
    headers: { accept: 'application/json' },
  });
  if (!response.ok)
    throw new Error(
      'The public X embed is unavailable. Connect X or supply an excerpt. Your link stays saved.',
    );
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 64_000) throw new Error('The public X embed exceeded its size limit.');
    chunks.push(chunk);
  }
  return parseXEmbed(JSON.parse(Buffer.concat(chunks).toString('utf8')), post[1]);
}
