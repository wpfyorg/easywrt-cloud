import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startApp, pairedRouter, signIn } from './helpers.mjs';

const DAY = 86400;

const dayAt = ts => new Date(ts * 1000).toISOString().slice(0, 10).replaceAll('-', '');

function piecePath(kind, day) {
  return `/v1/history-store/${kind}/${day}`;
}

function putPiece(app, token, kind, day, body, options = {}) {
  return app.api.request('PUT', piecePath(kind, day), {
    cookie: false,
    auth: token,
    raw: body,
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-History-Epoch': String(options.epoch ?? 0),
      'X-History-Days': String(options.days ?? 30),
    },
  });
}

async function enableStore(app, token, days = 30) {
  const res = await app.api.postJson('/v1/history-store/settings', { enabled: true, days }, { auth: token });
  assert.equal(res.status, 200);
}

const listStore = (app, token) => app.api.apiGet('/v1/history-store', token);
const getPiece = (app, token, kind, day) => app.api.apiGet(piecePath(kind, day), token);
const pieceFile = (app, routerId, kind, day) =>
  join(app.dataDir, 'backups', String(routerId), 'history', `${kind}-${day}.bin`);

test('history move: owner moves pieces, settings and epoch; refusals and page controls', async () => {
  const app = await startApp();
  try {
    const a = await pairedRouter(app, 'owner@example.com');
    const b = await pairedRouter(app, 'owner@example.com');
    await signIn(app, 'other@example.com');
    const c = await pairedRouter(app, 'other@example.com');
    await signIn(app, 'owner@example.com');
    const today = dayAt(app.now);

    const offPage = await app.api.get(`/routers/${a.id}`);
    assert.match(offPage.text, /History storage: Off · 0 B of 24\.0 MB · last update never/);
    assert.doesNotMatch(offPage.text, /Move saved history to another router/);
    assert.doesNotMatch(offPage.text, /Delete saved history/);

    await enableStore(app, a.token, 90);
    assert.equal((await app.api.postJson('/v1/history-store/clear', { epoch: 4 }, { auth: a.token })).status, 200);
    assert.equal((await putPiece(app, a.token, 'events', today, Buffer.from('moved-data'), { epoch: 4, days: 90 })).status, 200);
    // Target has settings but no pieces, so it is allowed and gets overwritten.
    await enableStore(app, b.token, 7);
    assert.equal((await app.api.postJson('/v1/history-store/clear', { epoch: 9 }, { auth: b.token })).status, 200);

    const onPage = await app.api.get(`/routers/${a.id}`);
    assert.match(onPage.text, /History storage: On · 10 B of 24\.0 MB · last update \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/);
    assert.match(onPage.text, /Move saved history to another router/);
    assert.match(onPage.text, new RegExp(`<option value="${b.id}">`));
    assert.match(onPage.text, new RegExp(`action="/routers/${a.id}/history/move"`));
    assert.match(onPage.text, /data-confirm="Move saved history to the selected router\?/);
    assert.match(onPage.text, new RegExp(`action="/routers/${a.id}/history/delete"`));
    assert.match(onPage.text, /data-confirm="Delete all saved history for this router\?/);
    assert.doesNotMatch(onPage.text, new RegExp(`<option value="${c.id}">`));

    // No session or wrong origin cannot move.
    const noSession = await app.api.request('POST', `/routers/${a.id}/history/move`, {
      cookie: false, auth: a.token, form: { target: b.id }, headers: { Origin: app.base },
    });
    assert.equal(noSession.status, 303);
    assert.equal(noSession.headers.get('location'), '/login?next=/routers');
    const noOrigin = await app.api.request('POST', `/routers/${a.id}/history/move`, { form: { target: b.id } });
    assert.equal(noOrigin.status, 403);
    assert.equal((await listStore(app, a.token)).data.pieces.length, 1);

    // Another account's router is not a valid target.
    const foreign = await app.api.postForm(`/routers/${a.id}/history/move`, { target: c.id });
    assert.equal(foreign.status, 404);
    assert.equal((await listStore(app, a.token)).data.pieces.length, 1);
    assert.equal((await listStore(app, c.token)).data.pieces.length, 0);

    const moved = await app.api.postForm(`/routers/${a.id}/history/move`, { target: b.id });
    assert.equal(moved.status, 303);
    assert.equal(moved.headers.get('location'), `/routers/${b.id}?msg=history_moved`);

    const aList = await listStore(app, a.token);
    assert.equal(aList.data.enabled, false);
    assert.equal(aList.data.days, 30);
    assert.equal(aList.data.epoch, 0);
    assert.deepEqual(aList.data.pieces, []);
    const bList = await listStore(app, b.token);
    assert.equal(bList.data.enabled, true);
    assert.equal(bList.data.days, 90);
    assert.equal(bList.data.epoch, 4);
    assert.equal(bList.data.used, 'moved-data'.length);
    assert.equal(bList.data.pieces.length, 1);
    assert.equal(bList.data.pieces[0].router_id, undefined);
    assert.equal(bList.data.pieces[0].epoch, 4);
    assert.equal(existsSync(pieceFile(app, a.id, 'events', today)), false);
    assert.equal(readFileSync(pieceFile(app, b.id, 'events', today), 'utf8'), 'moved-data');
    assert.equal((await getPiece(app, a.token, 'events', today)).status, 404);
    assert.equal((await getPiece(app, b.token, 'events', today)).text, 'moved-data');

    // Target with pieces is refused; its own piece stays and the source keeps its piece.
    await enableStore(app, a.token, 90);
    assert.equal((await putPiece(app, a.token, 'states', today, Buffer.from('source-two'), { epoch: 5, days: 90 })).status, 200);
    const refused = await app.api.postForm(`/routers/${a.id}/history/move`, { target: b.id });
    assert.equal(refused.status, 303);
    assert.equal(refused.headers.get('location'), `/routers/${b.id}?err=history_target_used`);
    const targetPage = await app.api.get(refused.headers.get('location'));
    assert.match(targetPage.text, /already has saved history\. Delete its saved history first/);
    assert.match(targetPage.text, /Delete saved history/);
    assert.equal((await getPiece(app, b.token, 'events', today)).text, 'moved-data');
    assert.equal((await getPiece(app, a.token, 'states', today)).text, 'source-two');

    // Deleting the target's saved history first allows the move.
    const deleted = await app.api.postForm(`/routers/${b.id}/history/delete`, {});
    assert.equal(deleted.status, 303);
    assert.equal(deleted.headers.get('location'), `/routers/${b.id}?msg=history_deleted`);
    assert.equal((await listStore(app, b.token)).data.pieces.length, 0);
    assert.equal(existsSync(pieceFile(app, b.id, 'events', today)), false);
    const afterDeletePage = await app.api.get(`/routers/${b.id}`);
    assert.match(afterDeletePage.text, /History storage: On · 0 B of 24\.0 MB · last update never/);
    assert.doesNotMatch(afterDeletePage.text, /Delete saved history/);

    const movedAgain = await app.api.postForm(`/routers/${a.id}/history/move`, { target: b.id });
    assert.equal(movedAgain.status, 303);
    assert.equal(movedAgain.headers.get('location'), `/routers/${b.id}?msg=history_moved`);
    assert.equal((await getPiece(app, b.token, 'states', today)).text, 'source-two');
    assert.equal((await getPiece(app, a.token, 'states', today)).status, 404);
  } finally {
    await app.close();
  }
});

test('history move: a failure halfway leaves everything with the old router', async () => {
  const app = await startApp();
  try {
    const a = await pairedRouter(app, 'owner@example.com');
    const b = await pairedRouter(app, 'owner@example.com');
    const today = dayAt(app.now);
    await enableStore(app, a.token, 30);
    assert.equal((await putPiece(app, a.token, 'events', today, Buffer.from('stay-put'), { days: 30 })).status, 200);
    const sourceFile = pieceFile(app, a.id, 'events', today);

    app.ctx.db.exec(`CREATE TRIGGER fail_history_move BEFORE UPDATE OF router_id ON history_pieces
      BEGIN SELECT RAISE(ABORT, 'boom'); END;`);
    const failed = await app.api.postForm(`/routers/${a.id}/history/move`, { target: b.id });
    assert.equal(failed.status, 500);
    app.ctx.db.exec('DROP TRIGGER fail_history_move');

    const aList = await listStore(app, a.token);
    assert.equal(aList.data.enabled, true);
    assert.equal(aList.data.days, 30);
    assert.equal(aList.data.used, 'stay-put'.length);
    assert.equal(aList.data.pieces.length, 1);
    assert.equal(readFileSync(sourceFile, 'utf8'), 'stay-put');
    assert.equal((await getPiece(app, a.token, 'events', today)).text, 'stay-put');
    const bList = await listStore(app, b.token);
    assert.equal(bList.data.enabled, false);
    assert.deepEqual(bList.data.pieces, []);
    assert.equal(existsSync(pieceFile(app, b.id, 'events', today)), false);
    assert.equal(existsSync(join(app.dataDir, 'backups', String(b.id))), false);

    const moved = await app.api.postForm(`/routers/${a.id}/history/move`, { target: b.id });
    assert.equal(moved.status, 303);
    assert.equal(moved.headers.get('location'), `/routers/${b.id}?msg=history_moved`);
    assert.equal(readFileSync(pieceFile(app, b.id, 'events', today), 'utf8'), 'stay-put');
  } finally {
    await app.close();
  }
});

test('history delete: disconnecting a router removes its files and a reused id sees nothing', async () => {
  const app = await startApp();
  try {
    const old = await pairedRouter(app, 'owner@example.com');
    const today = dayAt(app.now);
    await enableStore(app, old.token, 30);
    assert.equal((await putPiece(app, old.token, 'events', today, Buffer.from('old-router-data'), { days: 30 })).status, 200);
    const file = pieceFile(app, old.id, 'events', today);
    assert.equal(existsSync(file), true);

    const deleted = await app.api.postForm(`/routers/${old.id}/delete`, {});
    assert.equal(deleted.status, 303);
    assert.equal(existsSync(join(app.dataDir, 'backups', String(old.id))), false);

    const fresh = await pairedRouter(app, 'owner@example.com');
    assert.equal(fresh.id, old.id);
    assert.equal(existsSync(file), false);
    const list = await listStore(app, fresh.token);
    assert.equal(list.data.enabled, false);
    assert.equal(list.data.used, 0);
    assert.deepEqual(list.data.pieces, []);
    assert.equal((await getPiece(app, fresh.token, 'events', today)).status, 404);
    assert.equal((await getPiece(app, old.token, 'events', today)).status, 401);
  } finally {
    await app.close();
  }
});
