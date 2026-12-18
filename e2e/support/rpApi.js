const { requireRpEnv } = require('./env');

const PAGE_SIZE = 300;

const sleep = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

function apiV1() {
  // Reads are served by v1 only; the agent may report through the async v2 endpoint.
  return requireRpEnv().endpoint.replace(/\/api\/v[12]\/?$/, '/api/v1');
}

const apiBase = () => `${apiV1()}/${requireRpEnv().project}`;

async function request(method, url, body) {
  const { apiKey } = requireRpEnv();
  const res = await fetch(`${apiBase()}/${url}`, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const error = new Error(`${method} ${url}: ${res.status} ${await res.text()}`);
    error.status = res.status;
    throw error;
  }
  return res.json();
}

const get = (url) => request('GET', url);

/** Content of a log attachment (`binaryContent.id`) as a Buffer. */
async function getAttachment(id) {
  const { apiKey, project } = requireRpEnv();
  const res = await fetch(`${apiV1()}/data/${project}/${id}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (!res.ok) throw new Error(`GET data/${id}: ${res.status} ${await res.text()}`);
  return Buffer.from(await res.arrayBuffer());
}

async function getAllPages(url) {
  const content = [];
  for (let page = 1; ; page += 1) {
    // eslint-disable-next-line no-await-in-loop
    const res = await get(`${url}&page.size=${PAGE_SIZE}&page.page=${page}`);
    content.push(...res.content);
    if (page >= res.page.totalPages) return content;
  }
}

const getLaunch = (uuid) => get(`launch/uuid/${uuid}`);

const getItems = (launchId) => getAllPages(`item?filter.eq.launchId=${launchId}`);

const retriesOf = (items) => items.flatMap((item) => item.retries || []);

/**
 * Logs of the launch items. Earlier attempts of retried tests are detached from the
 * launch, so their own logs are read by item.
 */
async function getLogs(launchId, items = []) {
  const logs = await getAllPages(`log?filter.eq.launchId=${launchId}`);
  for (const retry of retriesOf(items)) {
    // eslint-disable-next-line no-await-in-loop
    logs.push(...(await getAllPages(`log?filter.eq.item=${retry.id}`)));
  }
  return logs;
}

function findLaunches({ name, attributes = [] }) {
  const filters = [`filter.eq.name=${encodeURIComponent(name)}`];
  for (const { key, value } of attributes) {
    filters.push(`filter.has.compositeAttribute=${encodeURIComponent(`${key}:${value}`)}`);
  }
  return getAllPages(`launch?${filters.join('&')}`);
}

/**
 * Polls until the launch exists and, unless `finished: false`, has an end time.
 * Then waits for the item count to settle, since async (v2) reporting may still
 * be writing items, and, when `settled` (default: `finished`), for no item to be
 * IN_PROGRESS. Returns `{ launch, items, logs }`.
 */
async function waitForLaunch(
  uuid,
  { finished = true, settled = finished, timeout = 90000, interval = 2000 } = {},
) {
  const deadline = Date.now() + timeout;
  let lastError;
  let previousCount = -1;

  while (Date.now() < deadline) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const launch = await getLaunch(uuid);
      if (!finished || launch.endTime) {
        // eslint-disable-next-line no-await-in-loop
        const items = await getItems(launch.id);
        const done = [...items, ...retriesOf(items)].every((item) => item.status !== 'IN_PROGRESS');
        if (items.length === previousCount && (done || !settled)) {
          // eslint-disable-next-line no-await-in-loop
          const logs = await getLogs(launch.id, items);
          return { launch, items, logs };
        }
        previousCount = items.length;
      }
    } catch (err) {
      if (err.status !== 404) throw err;
      lastError = err;
    }
    // eslint-disable-next-line no-await-in-loop
    await sleep(interval);
  }
  throw new Error(
    `e2e: launch ${uuid} was not ready within ${timeout} ms${lastError ? ` (${lastError.message})` : ''}`,
  );
}

/** Starts a launch outside the agent. Returns its UUID. */
async function startLaunch({ name, attributes = [] }) {
  const res = await request('POST', 'launch', {
    name,
    attributes,
    startTime: new Date().toISOString(),
  });
  return res.id;
}

function finishLaunch(uuid) {
  return request('PUT', `launch/${uuid}/finish`, { endTime: new Date().toISOString() });
}

module.exports = {
  getLaunch,
  getItems,
  getLogs,
  getAttachment,
  findLaunches,
  waitForLaunch,
  startLaunch,
  finishLaunch,
};
