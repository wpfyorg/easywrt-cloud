import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, pairedRouter, signIn, client } from './helpers.mjs';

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

test('history move: owner moves pieces and settings, source switches off; refusals and state', async () => {
  const app = await startApp();
  try {
    const a = await pairedRouter(app, 'owner@example.com');
    const b = await pairedRouter(app, 'owner@example.com');
    await signIn(app, 'other@example.com');
    const c = await pairedRouter(app, 'other@example.com');
    await signIn(app, 'owner@example.com');
    const today = dayAt(app.now);

    let state = await app.api.app('/state');
    assert.deepEqual(state.data.routers.find(r => r.id === a.id).history, {
      enabled: false, days: 30, epoch: 0, count: 0, used: 0, updated: null, max: 24 * 1024 * 1024,
    });

    await enableStore(app, a.token, 90);
    const clearA = await app.api.postJson('/v1/history-store/clear', { epoch: 4 }, { auth: a.token });
    assert.equal(clearA.status, 200);
    assert.equal(clearA.data.epoch, 5);
    assert.equal((await putPiece(app, a.token, 'events', today, Buffer.from('moved-data'), { epoch: 5, days: 90 })).status, 200);
    // Target has settings but no pieces, so it is allowed and gets overwritten.
    await enableStore(app, b.token, 7);
    const clearB = await app.api.postJson('/v1/history-store/clear', { epoch: 9 }, { auth: b.token });
    assert.equal(clearB.status, 200);
    assert.equal(clearB.data.epoch, 10);

    state = await app.api.app('/state');
    const shown = state.data.routers.find(r => r.id === a.id).history;
    assert.equal(shown.enabled, true);
    assert.equal(shown.used, 'moved-data'.length);
    assert.equal(shown.updated, app.now);
    assert.equal(shown.count, 1);

    // No session or wrong origin cannot move.
    const noSession = await client(app.base).post(`/routers/${a.id}/history/move`, { target: b.id });
    assert.equal(noSession.status, 401);
    const noOrigin = await app.api.request('POST', `/app-api/routers/${a.id}/history/move`, {
      json: { target: b.id }, headers: {},
    });
    assert.equal(noOrigin.status, 403);
    assert.equal((await listStore(app, a.token)).data.pieces.length, 1);

    // Another account's router is not a valid target.
    const foreign = await app.api.post(`/routers/${a.id}/history/move`, { target: c.id });
    assert.equal(foreign.status, 404);
    assert.equal((await listStore(app, a.token)).data.pieces.length, 1);
    assert.equal((await listStore(app, c.token)).data.pieces.length, 0);

    const moved = await app.api.post(`/routers/${a.id}/history/move`, { target: b.id });
    assert.equal(moved.status, 200);
    assert.equal(moved.data.target, b.id);

    const aList = await listStore(app, a.token);
    assert.equal(aList.data.enabled, false);
    assert.equal(aList.data.days, 90);
    assert.equal(aList.data.epoch, 6);
    assert.deepEqual(aList.data.pieces, []);
    const bList = await listStore(app, b.token);
    assert.equal(bList.data.enabled, true);
    assert.equal(bList.data.days, 90);
    assert.equal(bList.data.epoch, 11);
    assert.equal(bList.data.used, 'moved-data'.length);
    assert.equal(bList.data.pieces.length, 1);
    assert.equal(bList.data.pieces[0].router_id, undefined);
    assert.equal(bList.data.pieces[0].epoch, 5);
    assert.equal((await getPiece(app, a.token, 'events', today)).status, 404);
    assert.equal((await getPiece(app, b.token, 'events', today)).text, 'moved-data');

    // Moving switched storage off and raised the old router's epoch.
    assert.equal((await putPiece(app, a.token, 'events', today, Buffer.from('nope'), { epoch: 5, days: 90 })).status, 409);
    await enableStore(app, a.token, 90);
    assert.equal((await putPiece(app, a.token, 'events', today, Buffer.from('old-epoch'), { epoch: 5, days: 90 })).status, 409);

    // Target with pieces is refused; its own piece stays and the source keeps its piece.
    assert.equal((await putPiece(app, a.token, 'states', today, Buffer.from('source-two'), { epoch: 6, days: 90 })).status, 200);
    const refused = await app.api.post(`/routers/${a.id}/history/move`, { target: b.id });
    assert.equal(refused.status, 409);
    assert.equal(refused.data.code, 'history_target_used');
    assert.equal((await getPiece(app, b.token, 'events', today)).text, 'moved-data');
    assert.equal((await getPiece(app, a.token, 'states', today)).text, 'source-two');

    // Deleting the target's saved history first switches it off and allows the move.
    const deleted = await app.api.post(`/routers/${b.id}/history/delete`, {});
    assert.equal(deleted.status, 200);
    const bAfterDelete = await listStore(app, b.token);
    assert.equal(bAfterDelete.data.enabled, false);
    assert.equal(bAfterDelete.data.pieces.length, 0);
    assert.equal(bAfterDelete.data.epoch, 12);
    assert.equal((await putPiece(app, b.token, 'events', today, Buffer.from('x'), { epoch: 11, days: 7 })).status, 409);

    const movedAgain = await app.api.post(`/routers/${a.id}/history/move`, { target: b.id });
    assert.equal(movedAgain.status, 200);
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

    app.ctx.db.exec(`CREATE TRIGGER fail_history_move BEFORE UPDATE OF router_id ON history_pieces
      BEGIN SELECT RAISE(ABORT, 'boom'); END;`);
    const failed = await app.api.post(`/routers/${a.id}/history/move`, { target: b.id });
    assert.equal(failed.status, 500);
    app.ctx.db.exec('DROP TRIGGER fail_history_move');

    const aList = await listStore(app, a.token);
    assert.equal(aList.data.enabled, true);
    assert.equal(aList.data.days, 30);
    assert.equal(aList.data.used, 'stay-put'.length);
    assert.equal(aList.data.pieces.length, 1);
    assert.equal((await getPiece(app, a.token, 'events', today)).text, 'stay-put');
    const bList = await listStore(app, b.token);
    assert.equal(bList.data.enabled, false);
    assert.deepEqual(bList.data.pieces, []);

    const moved = await app.api.post(`/routers/${a.id}/history/move`, { target: b.id });
    assert.equal(moved.status, 200);
    assert.equal((await getPiece(app, b.token, 'events', today)).text, 'stay-put');
  } finally {
    await app.close();
  }
});

test('history delete: removing a router deletes its pieces and a reused id sees nothing', async () => {
  const app = await startApp();
  try {
    const old = await pairedRouter(app, 'owner@example.com');
    const today = dayAt(app.now);
    await enableStore(app, old.token, 30);
    assert.equal((await putPiece(app, old.token, 'events', today, Buffer.from('old-router-data'), { days: 30 })).status, 200);

    const deleted = await app.api.post(`/routers/${old.id}/delete`, {});
    assert.equal(deleted.status, 200);
    assert.equal(app.ctx.db.prepare('SELECT count(*) AS n FROM history_pieces WHERE router_id = ?').get(old.id).n, 0);

    const fresh = await pairedRouter(app, 'owner@example.com');
    assert.equal(fresh.id, old.id);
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
