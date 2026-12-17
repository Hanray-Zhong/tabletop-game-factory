import { describe, expect, it } from 'vitest';
import {
  computeStateHash,
  createPrng,
  exportDiagnosticsBundle,
  exportReplaySnapshot,
  fastForwardPlaytestScenario,
  PLAYTEST_SCENARIO_FAMILIES,
  redactSensitive,
  verifyReplay,
  type DiagnosticLogEntry,
  type GameAction,
  type GameConfig,
  type GameDefinition,
  type PlaytestScenario,
} from '../src/index.js';

interface TestState {
  playerIds: string[];
  turnIndex: number;
  hp: Record<string, number>;
  deckSeedRoll: number;
  finished: boolean;
}

type TestAction =
  | { type: 'STRIKE'; amount: number }
  | { type: 'PASS' }
  | { type: 'CORRUPT_HP' };

interface TestView {
  viewerId: string;
  activePlayerId: string | null;
  hp: Record<string, number>;
}

const testDef: GameDefinition<TestState, TestAction, TestView> = {
  id: 'scenario-toy',
  minPlayers: 2,
  maxPlayers: 2,
  createInitialState(config: GameConfig, seed: string): TestState {
    const rng = createPrng(seed);
    const hp: Record<string, number> = {};
    for (const id of config.playerIds) {
      hp[id] = 10;
    }
    return {
      playerIds: [...config.playerIds],
      turnIndex: 0,
      hp,
      deckSeedRoll: rng.nextInt(1, 6),
      finished: false,
    };
  },
  getActivePlayerId(state: TestState): string | null {
    if (state.finished) return null;
    return state.playerIds[state.turnIndex % state.playerIds.length] ?? null;
  },
  validateAction(state: TestState, action: TestAction, actorId: string) {
    if (state.finished) {
      return { valid: false, reason: 'Match already ended', clauseId: 'R-END' };
    }
    if (actorId !== this.getActivePlayerId(state)) {
      return { valid: false, reason: 'Not active player', clauseId: 'R-TURN' };
    }
    if (action.type === 'STRIKE') {
      if (!Number.isInteger(action.amount) || action.amount < 1 || action.amount > 5) {
        return { valid: false, reason: 'Strike amount out of range', clauseId: 'R-STRIKE-RANGE' };
      }
      return { valid: true };
    }
    if (action.type === 'PASS' || action.type === 'CORRUPT_HP') {
      return { valid: true };
    }
    return { valid: false, reason: 'Unsupported action', clauseId: 'R-ACTION' };
  },
  getLegalActions(state: TestState, actorId: string): TestAction[] {
    if (state.finished || actorId !== this.getActivePlayerId(state)) return [];
    return [{ type: 'STRIKE', amount: 2 }, { type: 'PASS' }];
  },
  applyAction(state: TestState, action: TestAction, actorId: string) {
    const targetId = state.playerIds.find((id) => id !== actorId) ?? actorId;
    const nextHp = { ...state.hp };
    if (action.type === 'STRIKE') {
      const updated = Math.max(0, (nextHp[targetId] ?? 0) - action.amount);
      nextHp[targetId] = updated;
      return {
        state: {
          ...state,
          hp: nextHp,
          turnIndex: state.turnIndex + 1,
          finished: updated === 0,
        },
        events: [{ type: 'STRUCK', actorId, clauseId: 'R-STRIKE' }],
      };
    }
    if (action.type === 'CORRUPT_HP') {
      nextHp[targetId] = -5;
      return {
        state: {
          ...state,
          hp: nextHp,
          turnIndex: state.turnIndex + 1,
        },
        events: [{ type: 'CORRUPTED', actorId, clauseId: 'R-CORRUPT' }],
      };
    }
    return {
      state: {
        ...state,
        turnIndex: state.turnIndex + 1,
      },
      events: [{ type: 'PASSED', actorId, clauseId: 'R-PASS' }],
    };
  },
  projectPlayerView(state: TestState, viewerId: string): TestView {
    return {
      viewerId,
      activePlayerId: this.getActivePlayerId(state),
      hp: { ...state.hp },
    };
  },
  getOutcome(state: TestState) {
    if (!state.finished) return null;
    const winnerId = state.playerIds.find((id) => (state.hp[id] ?? 0) > 0) ?? null;
    return { status: 'win', winnerId, scores: { ...state.hp } };
  },
  checkInvariant(state: TestState): string | null {
    for (const [playerId, value] of Object.entries(state.hp)) {
      if (value < 0) {
        return `Negative HP detected for ${playerId}: ${value}`;
      }
    }
    return null;
  },
};

describe('redactSensitive', () => {
  it('redacts secret keys case-insensitively while preserving correlation IDs', () => {
    const input = {
      password: 'plain-password',
      PasswordHash: 'hash-abc',
      salt: 'salt-xyz',
      cookie: 'tgf_session=raw-cookie',
      'Set-Cookie': ['tgf_session=set-cookie-val; HttpOnly'],
      Authorization: 'Bearer jwt-secret-token',
      token: 'raw-token',
      seatToken: 'seat-secret-123',
      sessionToken: 'session-secret-456',
      tgf_session: 'session-cookie-789',
      secret: 'top-secret',
      apiKey: 'ak-live-999',
      'X-Auth-Token': 'header-secret',
      seat_token: 'snake-seat-token',
      accessToken: 'access-tok-1',
      tokenHash: 'tok-hash-1',
      tokenValue: 'tok-val-1',
      userCredential: 'cred-single',
      userCredentials: { user: 'a', pass: 'b' },
      // Non-secret correlation IDs & tabletop token terms that must remain intact
      clientSessionId: 'cs_123456',
      requestId: 'req_abcdef',
      roomCode: 'RM42XY',
      gameId: 'reference-duel',
      playerId: 'p1',
      scenarioId: 'pre-endgame-lethal',
      errorCode: 'ROOM_FULL',
      TOKEN_HP: 10,
      TOKEN_RES: 4,
      TOKEN_SHD: 2,
      tokenCount: 5,
      tokenSlot: 'SLOT_TOKEN_A',
    };

    const snapshotBefore = JSON.stringify(input);
    const output = redactSensitive(input);

    // Must not mutate input
    expect(JSON.stringify(input)).toBe(snapshotBefore);

    expect(output.password).toBe('[REDACTED]');
    expect(output.PasswordHash).toBe('[REDACTED]');
    expect(output.salt).toBe('[REDACTED]');
    expect(output.cookie).toBe('[REDACTED]');
    expect(output['Set-Cookie']).toBe('[REDACTED]');
    expect(output.Authorization).toBe('[REDACTED]');
    expect(output.token).toBe('[REDACTED]');
    expect(output.seatToken).toBe('[REDACTED]');
    expect(output.sessionToken).toBe('[REDACTED]');
    expect(output.tgf_session).toBe('[REDACTED]');
    expect(output.secret).toBe('[REDACTED]');
    expect(output.apiKey).toBe('[REDACTED]');
    expect(output['X-Auth-Token']).toBe('[REDACTED]');
    expect(output.seat_token).toBe('[REDACTED]');
    expect(output.accessToken).toBe('[REDACTED]');
    expect(output.tokenHash).toBe('[REDACTED]');
    expect(output.tokenValue).toBe('[REDACTED]');
    expect(output.userCredential).toBe('[REDACTED]');
    expect(output.userCredentials).toBe('[REDACTED]');

    expect(output.clientSessionId).toBe('cs_123456');
    expect(output.requestId).toBe('req_abcdef');
    expect(output.roomCode).toBe('RM42XY');
    expect(output.gameId).toBe('reference-duel');
    expect(output.playerId).toBe('p1');
    expect(output.scenarioId).toBe('pre-endgame-lethal');
    expect(output.errorCode).toBe('ROOM_FULL');
    expect(output.TOKEN_HP).toBe(10);
    expect(output.TOKEN_RES).toBe(4);
    expect(output.TOKEN_SHD).toBe(2);
    expect(output.tokenCount).toBe(5);
    expect(output.tokenSlot).toBe('SLOT_TOKEN_A');
  });

  it('redacts hidden gameplay keys while keeping safe public count keys', () => {
    const input = {
      hand: [{ instanceId: 'c1' }],
      HANDS: { p1: ['c1'], p2: ['c2'] },
      deck: ['c3', 'c4'],
      decks: { p1: ['c3'] },
      hiddenCards: ['c5'],
      opponentHand: ['c6'],
      playerHands: { p2: ['c6'] },
      viewerHand: ['c1'],
      handCount: 3,
      deckCount: 12,
      opponentHandCount: 4,
    };

    const output = redactSensitive(input);
    expect(output.hand).toBe('[REDACTED_HIDDEN_INFO]');
    expect(output.HANDS).toBe('[REDACTED_HIDDEN_INFO]');
    expect(output.deck).toBe('[REDACTED_HIDDEN_INFO]');
    expect(output.decks).toBe('[REDACTED_HIDDEN_INFO]');
    expect(output.hiddenCards).toBe('[REDACTED_HIDDEN_INFO]');
    expect(output.opponentHand).toBe('[REDACTED_HIDDEN_INFO]');
    expect(output.playerHands).toBe('[REDACTED_HIDDEN_INFO]');
    expect(output.viewerHand).toBe('[REDACTED_HIDDEN_INFO]');

    expect(output.handCount).toBe(3);
    expect(output.deckCount).toBe(12);
    expect(output.opponentHandCount).toBe(4);
  });

  it('scrubs data URIs, blob URLs, inline auth tokens, and OS home paths inside strings', () => {
    const input = {
      img: 'failed on data:image/png;base64,iVBORw0KGgoAAAANSUhEUg== at slot',
      appBlob: 'payload data:application/octet-stream;base64,AAAA done',
      blobHttp: 'url=blob:http://127.0.0.1:5173/abc-123',
      blobHttps: 'url=blob:https://example.com/def-456',
      inlineAuth: 'Authorization=Bearer eyJhbGciOiJIUzI1NiJ9 cookie tgf_session=sess123 seatToken=st999',
      macPath: 'Error at /Users/alice/workspace/repo/src/index.ts:12:4',
      linuxPath: 'Error at /home/bob/projects/app/main.ts:9',
      winPath: 'Error at C:\\Users\\carol\\Documents\\game\\save.json',
    };

    const output = redactSensitive(input);
    expect(output.img).toBe('failed on [REDACTED_DATA_URI] at slot');
    expect(output.appBlob).toBe('payload [REDACTED_DATA_URI] done');
    expect(output.blobHttp).toBe('url=[REDACTED_DATA_URI]');
    expect(output.blobHttps).toBe('url=[REDACTED_DATA_URI]');

    expect(output.inlineAuth).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(output.inlineAuth).not.toContain('sess123');
    expect(output.inlineAuth).not.toContain('st999');
    expect(output.inlineAuth).toContain('Bearer [REDACTED]');
    expect(output.inlineAuth).toContain('tgf_session=[REDACTED]');
    expect(output.inlineAuth).toContain('seatToken=[REDACTED]');

    expect(output.macPath).toBe('Error at <HOME>/workspace/repo/src/index.ts:12:4');
    expect(output.linuxPath).toBe('Error at <HOME>/projects/app/main.ts:9');
    expect(output.winPath).toBe('Error at <HOME>/Documents\\game\\save.json');
    expect(output.macPath).not.toContain('alice');
    expect(output.linuxPath).not.toContain('bob');
    expect(output.winPath).not.toContain('carol');
  });

  it('handles circular references, depth > 6, arrays > 32, strings > 2048, and Error instances safely', () => {
    const cyclic: Record<string, unknown> = { label: 'root' };
    cyclic.self = cyclic;

    const shared = { tag: 'shared-ok' };
    const deep = {
      l1: { l2: { l3: { l4: { l5: { l6: { l7: { l8: 'too-deep' } } } } } } },
    };
    const err = new Error('Crash at /Users/alice/app.ts with Bearer tok123');
    err.stack = `Error: Crash at /Users/alice/app.ts\n    at main (/Users/alice/app.ts:1:1)\n${'x'.repeat(2500)}`;

    const longArray = Array.from({ length: 50 }, (_, idx) => idx);
    const longString = 'a'.repeat(3000);

    const payload = {
      cyclic,
      sharedA: shared,
      sharedB: shared,
      deep,
      err,
      longArray,
      longString,
    };

    const output = redactSensitive(payload) as unknown as {
      cyclic: { label: string; self: unknown };
      sharedA: { tag: string };
      sharedB: { tag: string };
      deep: { l1: { l2: { l3: { l4: { l5: { l6: unknown } } } } } };
      err: { name: string; message: string; stack: string };
      longArray: number[];
      longString: string;
    };

    expect(output.cyclic.label).toBe('root');
    expect(output.cyclic.self).toBe('[CIRCULAR]');
    expect(output.sharedA).toEqual({ tag: 'shared-ok' });
    expect(output.sharedB).toEqual({ tag: 'shared-ok' });

    const serializedDeep = JSON.stringify(output.deep);
    expect(serializedDeep).toContain('[MAX_DEPTH]');
    expect(serializedDeep).not.toContain('too-deep');

    expect(output.err.name).toBe('Error');
    expect(output.err.message).toBe('Crash at <HOME>/app.ts with Bearer [REDACTED]');
    expect(output.err.stack).not.toContain('/Users/alice');
    expect(output.err.stack.length).toBeLessThanOrEqual(2048);

    expect(output.longArray).toHaveLength(32);
    expect(output.longArray[0]).toBe(0);
    expect(output.longArray[31]).toBe(31);

    expect(output.longString.length).toBeLessThanOrEqual(2048);
  });

  it('scrubs URL query secrets, binary TypedArrays, Map/Set, and Error circular cause without mutating inputs', () => {
    const errWithCause = new Error('Outer failure') as Error & {
      cause?: unknown;
      seatToken?: string;
    };
    errWithCause.cause = errWithCause;
    errWithCause.seatToken = 'err-secret-token';

    const headerMap = new Map<string, unknown>([
      ['roomCode', 'RM1234'],
      ['apiKey', 'ak-map-secret'],
    ]);

    const raw = {
      url: new URL('https://example.com/games/reference-duel?seatToken=url-secret&roomCode=RM1234'),
      bytes: new Uint8Array([1, 2, 3, 4]),
      errWithCause,
      headerMap,
      tagSet: new Set(['ok', '/Users/alice/private']),
    };

    const redacted = redactSensitive(raw) as unknown as {
      url: string;
      bytes: string;
      errWithCause: { message: string; cause: string; seatToken: string };
      headerMap: { roomCode: string; apiKey: string };
      tagSet: string[];
    };

    expect(redacted.url).toBe('https://example.com/games/reference-duel?seatToken=[REDACTED]&roomCode=RM1234');
    expect(redacted.bytes).toBe('[REDACTED_BINARY]');
    expect(redacted.errWithCause.cause).toBe('[CIRCULAR]');
    expect(redacted.errWithCause.seatToken).toBe('[REDACTED]');
    expect(redacted.headerMap).toEqual({ roomCode: 'RM1234', apiKey: '[REDACTED]' });
    expect(redacted.tagSet).toEqual(['ok', '<HOME>/private']);
    expect(errWithCause.seatToken).toBe('err-secret-token');
  });

  it('prevents inline KV/JSON/escaped-path/URL-auth bypasses and handles AggregateError and null-proto Map keys', () => {
    const urlWithAuth = new URL(
      'https://alice:hunter2@example.com/Users/alice/game?seatToken=st1&salt=s1&roomCode=RM1',
    );
    const nullProtoKey = Object.create(null) as object;
    const mixedMap = new Map<unknown, unknown>([
      [nullProtoKey, 'safe-val'],
      ['seatToken', 'map-secret'],
    ]);
    const aggErr = new AggregateError(
      [new Error('Inner /Users/alice/x with Bearer tok1')],
      'Batch fail at C:\\\\Users\\\\carol\\\\app.ts',
    );

    const payload = {
      quotedKv:
        'password="my secret pass" client_secret=\'top secret\' password_hash=ph1 api_key=ak_live tokenHash=th1 tokenValue=tv1 tokenSecret=ts1 credentials=cr1 x-api-key=xak1 x-auth-token=xat1',
      queryStr: 'GET /cb?access_token=at1&authToken=at2&refresh_token=rt3&seat_token=st4&TOKEN_HP=7',
      rawJson:
        '{"password":"hunter2","clientSecret":"cs99","tokenHash":"th2","token_secret":"ts2","TOKEN_HP":8}',
      escapedJson: '{\\"password\\":\\"hunter2\\",\\"seatToken\\":\\"st999\\",\\"TOKEN_HP\\":9}',
      escapedJsonQuotes: '{\\"password\\":\\"a\\\\\\"b\\",\\"tokenValue\\":\\"tv2\\"}',
      escapedJsonNewline: '{\\"password\\":\\"a\\nb\\",\\"credentials\\":\\"a\\\\nb\\"}',
      escapedWinPath: '{"file":"C:\\\\Users\\\\carol\\\\Documents\\\\save.json"}',
      basicAuthUrlStr: 'connect to https://bob:s3cr3t@api.example.com/v1?room=RM1',
      emptyUserAuthUrlStr: 'connect to https://:secret@example.com/v1?room=RM2',
      urlWithAuth,
      mixedMap,
      aggErr,
    };

    const output = redactSensitive(payload) as unknown as {
      quotedKv: string;
      queryStr: string;
      rawJson: string;
      escapedJson: string;
      escapedJsonQuotes: string;
      escapedJsonNewline: string;
      escapedWinPath: string;
      basicAuthUrlStr: string;
      emptyUserAuthUrlStr: string;
      urlWithAuth: string;
      mixedMap: Record<string, unknown>;
      aggErr: { message: string; errors: Array<{ message: string }> };
    };

    expect(output.quotedKv).toBe(
      'password=[REDACTED] client_secret=[REDACTED] password_hash=[REDACTED] api_key=[REDACTED] tokenHash=[REDACTED] tokenValue=[REDACTED] tokenSecret=[REDACTED] credentials=[REDACTED] x-api-key=[REDACTED] x-auth-token=[REDACTED]',
    );
    expect(output.queryStr).toBe(
      'GET /cb?access_token=[REDACTED]&authToken=[REDACTED]&refresh_token=[REDACTED]&seat_token=[REDACTED]&TOKEN_HP=7',
    );
    expect(output.rawJson).toBe(
      '{"password":"[REDACTED]","clientSecret":"[REDACTED]","tokenHash":"[REDACTED]","token_secret":"[REDACTED]","TOKEN_HP":8}',
    );
    expect(output.escapedJson).toBe(
      '{\\"password\\":\\"[REDACTED]\\",\\"seatToken\\":\\"[REDACTED]\\",\\"TOKEN_HP\\":9}',
    );
    expect(output.escapedJsonQuotes).toBe(
      '{\\"password\\":\\"[REDACTED]\\",\\"tokenValue\\":\\"[REDACTED]\\"}',
    );
    expect(output.escapedJsonNewline).toBe(
      '{\\"password\\":\\"[REDACTED]\\",\\"credentials\\":\\"[REDACTED]\\"}',
    );
    expect(output.escapedWinPath).toBe('{"file":"<HOME>/Documents\\\\save.json"}');
    expect(output.escapedWinPath).not.toContain('carol');
    expect(output.basicAuthUrlStr).toBe(
      'connect to https://[REDACTED]:[REDACTED]@api.example.com/v1?room=RM1',
    );
    expect(output.emptyUserAuthUrlStr).toBe(
      'connect to https://[REDACTED]:[REDACTED]@example.com/v1?room=RM2',
    );

    expect(output.urlWithAuth).toBe(
      'https://[REDACTED]:[REDACTED]@example.com/<HOME>/game?seatToken=[REDACTED]&salt=[REDACTED]&roomCode=RM1',
    );
    expect(urlWithAuth.username).toBe('alice');
    expect(urlWithAuth.password).toBe('hunter2');

    expect(output.mixedMap.seatToken).toBe('[REDACTED]');
    expect(output.mixedMap['[UnprintableKey]']).toBe('safe-val');
    expect(output.aggErr.message).toBe('Batch fail at <HOME>/app.ts');
    expect(output.aggErr.errors).toHaveLength(1);
    expect(output.aggErr.errors[0]?.message).toBe('Inner <HOME>/x with Bearer [REDACTED]');
  });

  it('redacts real production session cookie name tgp_session and tgpSession across keys and inline strings', () => {
    const objInput = {
      tgp_session: 'real-cookie-val',
      tgpSession: 'real-camel-val',
      userTgpSessionId: 'nested-cookie-val',
      clientSessionId: 'cs_safe_keep',
    };
    const objOut = redactSensitive(objInput);
    expect(objOut.tgp_session).toBe('[REDACTED]');
    expect(objOut.tgpSession).toBe('[REDACTED]');
    expect(objOut.userTgpSessionId).toBe('[REDACTED]');
    expect(objOut.clientSessionId).toBe('cs_safe_keep');

    const headerStr = redactSensitive('Cookie: tgp_session=real-cookie-val');
    expect(headerStr).toBe('Cookie: tgp_session=[REDACTED]');
    expect(headerStr).not.toContain('real-cookie-val');

    const kvStr = redactSensitive('tgp_session=real-cookie-val');
    expect(kvStr).toBe('tgp_session=[REDACTED]');
    expect(kvStr).not.toContain('real-cookie-val');

    const camelKvStr = redactSensitive('tgpSession=real-cookie-val');
    expect(camelKvStr).toBe('tgpSession=[REDACTED]');

    const jsonStr = redactSensitive('{"tgp_session":"real-cookie-val"}');
    expect(jsonStr).toBe('{"tgp_session":"[REDACTED]"}');
    expect(jsonStr).not.toContain('real-cookie-val');

    const escapedJsonStr = redactSensitive('{\\"tgp_session\\":\\"real-cookie-val\\"}');
    expect(escapedJsonStr).toBe('{\\"tgp_session\\":\\"[REDACTED]\\"}');
    expect(escapedJsonStr).not.toContain('real-cookie-val');
  });
});

describe('exportDiagnosticsBundle', () => {
  it('outputs schemaVersion 1, summary counts, sanitized replay in solo mode, and zero leaked secrets', () => {
    const config: GameConfig = { playerIds: ['p1', 'p2'] };
    const scenario: PlaytestScenario<TestAction> = {
      scenarioId: 'lethal-next-turn',
      gameId: 'scenario-toy',
      family: 'seeded-fast-forward',
      title: '斩杀测试局面',
      description: '快进到斩杀前一步',
      clauseIds: ['R-STRIKE'],
      config,
      seed: 'seed-1',
      setupActions: [
        { actorId: 'p1', action: { type: 'STRIKE', amount: 5 } },
        { actorId: 'p2', action: { type: 'PASS' } },
      ],
    };
    const ff = fastForwardPlaytestScenario(testDef, scenario);

    const logs: DiagnosticLogEntry[] = [
      {
        ts: '2026-12-17T10:00:00.000Z',
        level: 'info',
        source: 'client',
        event: 'session.start',
        message: 'Started session at /Users/alice/game',
        clientSessionId: 'cs_001',
      },
      {
        ts: '2026-12-17T10:00:01.000Z',
        level: 'warn',
        source: 'game',
        event: 'pack.warn',
        message: 'Fallback image data:image/png;base64,SECRET_IMG_BYTES',
        clientSessionId: 'cs_001',
        meta: {
          seatToken: 'my-seat-secret',
          opponentHand: ['HIDDEN_CARD_X'],
        },
      },
      {
        ts: '2026-12-17T10:00:02.000Z',
        level: 'error',
        source: 'client',
        event: 'ws.error',
        message: 'Cookie tgf_session=super-secret-cookie rejected',
        clientSessionId: 'cs_001',
        meta: {
          password: 'hunter2',
          deck: ['HIDDEN_DECK_CARD'],
        },
      },
    ];

    const soloBundle = exportDiagnosticsBundle({
      exportedAt: '2026-12-17T10:05:00.000Z',
      clientSessionId: 'cs_001',
      gameId: 'scenario-toy',
      mode: 'solo',
      roomCode: null,
      scenarioId: 'lethal-next-turn',
      viewport: { width: 1280, height: 720, dpr: 2 },
      activePackMeta: {
        packId: 'pk-1',
        renderMode: 'full-card',
        ...({ strings: { CARD_01: 'Forbidden String' }, preview: 'data:image/png;base64,NOPE' } as Record<string, unknown>),
      },
      replay: exportReplaySnapshot({
        gameId: 'scenario-toy',
        config,
        seed: 'seed-1',
        actionLog: ff.actionLog,
        finalStateHash: ff.finalStateHash,
      }),
      clientLogs: logs,
    });

    expect(soloBundle.schemaVersion).toBe(1);
    expect(soloBundle.exportedAt).toBe('2026-12-17T10:05:00.000Z');
    expect(soloBundle.clientSessionId).toBe('cs_001');
    expect(soloBundle.mode).toBe('solo');
    expect(soloBundle.roomCode).toBeNull();
    expect(soloBundle.scenarioId).toBe('lethal-next-turn');
    expect(soloBundle.viewport).toEqual({ width: 1280, height: 720, dpr: 2 });
    expect(soloBundle.activePackMeta).toEqual({ packId: 'pk-1', renderMode: 'full-card' });
    expect(soloBundle.summary).toEqual({ totalClientLogs: 3, errorCount: 1, warnCount: 1 });
    expect(soloBundle.replay).not.toBeNull();
    if (soloBundle.replay) {
      expect(verifyReplay(testDef, soloBundle.replay)).toEqual({
        ok: true,
        finalStateHash: ff.finalStateHash,
      });
    }

    const soloJson = JSON.stringify(soloBundle);
    expect(soloJson).not.toContain('data:image');
    expect(soloJson).not.toContain('SECRET_IMG_BYTES');
    expect(soloJson).not.toContain('my-seat-secret');
    expect(soloJson).not.toContain('HIDDEN_CARD_X');
    expect(soloJson).not.toContain('super-secret-cookie');
    expect(soloJson).not.toContain('hunter2');
    expect(soloJson).not.toContain('HIDDEN_DECK_CARD');
    expect(soloJson).not.toContain('/Users/alice');
    expect(soloJson).not.toContain('Forbidden String');

    const onlineBundle = exportDiagnosticsBundle({
      exportedAt: '2026-12-17T10:06:00.000Z',
      clientSessionId: 'cs_001',
      gameId: 'scenario-toy',
      mode: 'online',
      roomCode: 'RM99AB',
      scenarioId: null,
      viewport: { width: 1440, height: 900, dpr: 1 },
      activePackMeta: null,
      replay: {
        gameId: 'scenario-toy',
        config,
        seed: 'seed-1',
        actionLog: ff.actionLog,
        finalStateHash: ff.finalStateHash,
      } as unknown as null,
      clientLogs: logs,
    });

    expect(onlineBundle.mode).toBe('online');
    expect(onlineBundle.roomCode).toBe('RM99AB');
    expect(onlineBundle.replay).toBeNull();
  });

  it('preserves more than 32 clientLogs while still capping nested meta arrays at 32', () => {
    const manyLogs: DiagnosticLogEntry[] = Array.from({ length: 45 }, (_, idx) => ({
      ts: '2026-12-17T10:00:00.000Z',
      level: idx % 5 === 0 ? 'error' : 'info',
      source: 'client',
      event: `ev.${idx}`,
      message: `msg ${idx}`,
      meta: {
        items: Array.from({ length: 40 }, (__, j) => j),
      },
    }));

    const bundle = exportDiagnosticsBundle({
      exportedAt: '2026-12-17T10:10:00.000Z',
      clientSessionId: 'cs_many',
      gameId: 'scenario-toy',
      mode: 'solo',
      viewport: { width: 1280, height: 720, dpr: 1 },
      clientLogs: manyLogs,
    });

    expect(bundle.clientLogs).toHaveLength(45);
    expect(bundle.summary).toEqual({ totalClientLogs: 45, errorCount: 9, warnCount: 0 });
    expect((bundle.clientLogs[0]?.meta?.items as number[])).toHaveLength(32);
  });

  it('redacts replay.activePackMeta.packId consistently and skips null or malformed clientLogs entries', () => {
    const config: GameConfig = { playerIds: ['p1', 'p2'] };
    const ff = fastForwardPlaytestScenario(testDef, {
      scenarioId: 'pack-path-check',
      gameId: 'scenario-toy',
      family: 'seeded-fast-forward',
      title: '包路径脱敏校验',
      description: '校验 replay.activePackMeta 与脏日志项安全处理',
      clauseIds: [],
      config,
      seed: 'seed-pack-1',
      setupActions: [{ actorId: 'p1', action: { type: 'PASS' } }],
    });

    const dirtyPackMeta = { packId: '/Users/alice/packs/pk-1', renderMode: 'full-card' as const };
    const malformedLogs = [
      null,
      undefined,
      'not-an-object',
      ['array-entry'],
      {
        ts: '2026-12-17T10:15:00.000Z',
        level: 'warn',
        source: 'client',
        event: 'valid.warn',
        message: 'Valid entry survives',
      },
    ] as unknown as DiagnosticLogEntry[];

    const bundle = exportDiagnosticsBundle({
      exportedAt: '2026-12-17T10:15:00.000Z',
      clientSessionId: 'cs_safe',
      gameId: 'scenario-toy',
      mode: 'solo',
      viewport: { width: 1280, height: 720, dpr: 1 },
      activePackMeta: dirtyPackMeta,
      replay: {
        gameId: 'scenario-toy',
        config,
        seed: 'seed-pack-1',
        actionLog: ff.actionLog,
        finalStateHash: ff.finalStateHash,
        activePackMeta: dirtyPackMeta,
      },
      clientLogs: malformedLogs,
    });

    expect(bundle.activePackMeta).toEqual({ packId: '<HOME>/packs/pk-1', renderMode: 'full-card' });
    expect(bundle.replay?.activePackMeta).toEqual({
      packId: '<HOME>/packs/pk-1',
      renderMode: 'full-card',
    });
    expect(bundle.replay).not.toBeNull();
    if (bundle.replay) {
      expect(verifyReplay(testDef, bundle.replay)).toEqual({
        ok: true,
        finalStateHash: ff.finalStateHash,
      });
    }
    expect(JSON.stringify(bundle)).not.toContain('/Users/alice');
    expect(bundle.clientLogs).toHaveLength(1);
    expect(bundle.summary).toEqual({ totalClientLogs: 1, errorCount: 0, warnCount: 1 });
  });
});

describe('fastForwardPlaytestScenario', () => {
  it('replays setupActions via validateAction/applyAction/checkInvariant and keeps verifyReplay compatible after further play', () => {
    expect(PLAYTEST_SCENARIO_FAMILIES).toHaveLength(6);

    const config: GameConfig = { playerIds: ['p1', 'p2'] };
    const scenario: PlaytestScenario<TestAction> = {
      scenarioId: 'midgame-strike',
      gameId: 'scenario-toy',
      family: 'seeded-fast-forward',
      title: '中盘击打前',
      description: '快进到即将击杀前一步',
      clauseIds: ['R-STRIKE', 'R-PASS'],
      config,
      seed: 'seed-ff-1',
      setupActions: [
        { actorId: 'p1', action: { type: 'STRIKE', amount: 5 } },
        { actorId: 'p2', action: { type: 'PASS' } },
      ],
    };

    const ff = fastForwardPlaytestScenario(testDef, scenario);
    expect(ff.stepCount).toBe(2);
    expect(ff.actionLog).toHaveLength(2);
    expect(ff.actionLog[0]?.stateHashAfter).toMatch(/^[0-9a-f]{64}$/);
    expect(ff.actionLog[1]?.stateHashAfter).toBe(ff.finalStateHash);
    expect(ff.state.hp.p2).toBe(5);
    expect(testDef.getActivePlayerId(ff.state)).toBe('p1');

    // Continue playing from fast-forwarded state
    const nextAction: TestAction = { type: 'STRIKE', amount: 5 };
    expect(testDef.validateAction(ff.state, nextAction, 'p1')).toEqual({ valid: true });
    const nextState = testDef.applyAction(ff.state, nextAction, 'p1').state;
    const endHash = computeStateHash(nextState);
    const fullLog = [...ff.actionLog, { actorId: 'p1', action: nextAction, stateHashAfter: endHash }];

    const snapshot = exportReplaySnapshot({
      gameId: 'scenario-toy',
      config,
      seed: 'seed-ff-1',
      actionLog: fullLog,
      finalStateHash: endHash,
    });
    expect(verifyReplay(testDef, snapshot)).toEqual({ ok: true, finalStateHash: endHash });

    const initialHash = computeStateHash(testDef.createInitialState(config, 'seed-empty'));
    const emptyScenario: PlaytestScenario<TestAction> = {
      scenarioId: 'natural-start',
      gameId: 'scenario-toy',
      family: 'full-playthrough',
      title: '自然开局',
      description: '零快进动作直接校验初始状态哈希',
      clauseIds: [],
      config,
      seed: 'seed-empty',
      setupActions: [],
      expectedStateHash: initialHash,
    };
    const emptyResult = fastForwardPlaytestScenario(testDef, emptyScenario);
    expect(emptyResult.stepCount).toBe(0);
    expect(emptyResult.actionLog).toEqual([]);
    expect(emptyResult.finalStateHash).toBe(initialHash);
  });

  it('rejects illegal action with step index & clauseId, invariant violation, hash mismatch, and gameId mismatch', () => {
    const config: GameConfig = { playerIds: ['p1', 'p2'] };

    // 1. Illegal action at step 1
    const illegalScenario: PlaytestScenario<TestAction> = {
      scenarioId: 'bad-action',
      gameId: 'scenario-toy',
      family: 'negative-boundaries',
      title: '非法动作测试',
      description: '步骤 1 非法',
      clauseIds: ['R-STRIKE-RANGE'],
      config,
      seed: 's1',
      setupActions: [
        { actorId: 'p1', action: { type: 'PASS' } },
        { actorId: 'p2', action: { type: 'STRIKE', amount: 99 } },
      ],
    };
    expect(() => fastForwardPlaytestScenario(testDef, illegalScenario)).toThrow(
      /step 1.*R-STRIKE-RANGE/,
    );

    // 2. Invariant violation at step 0
    const invariantScenario: PlaytestScenario<TestAction> = {
      scenarioId: 'bad-invariant',
      gameId: 'scenario-toy',
      family: 'negative-boundaries',
      title: '不变量违背测试',
      description: '步骤 0 破坏血量不变量',
      clauseIds: ['R-CORRUPT'],
      config,
      seed: 's2',
      setupActions: [{ actorId: 'p1', action: { type: 'CORRUPT_HP' } }],
    };
    expect(() => fastForwardPlaytestScenario(testDef, invariantScenario)).toThrow(
      /step 0.*Negative HP/,
    );

    // 3. expectedStateHash mismatch
    const initialHash = computeStateHash(testDef.createInitialState(config, 's3'));
    const wrongHash = `${initialHash.slice(0, -1)}${initialHash.endsWith('0') ? '1' : '0'}`;
    const hashMismatchScenario: PlaytestScenario<TestAction> = {
      scenarioId: 'hash-drift',
      gameId: 'scenario-toy',
      family: 'seeded-fast-forward',
      title: '哈希漂移',
      description: '校验 expectedStateHash 漂移拦截',
      clauseIds: [],
      config,
      seed: 's3',
      setupActions: [],
      expectedStateHash: wrongHash,
    };
    expect(() => fastForwardPlaytestScenario(testDef, hashMismatchScenario)).toThrow(
      new RegExp(`${wrongHash}.*${initialHash}`),
    );

    // 4. gameId mismatch
    const wrongGameScenario: PlaytestScenario<GameAction> = {
      scenarioId: 'wrong-game',
      gameId: 'other-game',
      family: 'full-playthrough',
      title: '错误游戏',
      description: 'gameId 不匹配',
      clauseIds: [],
      config,
      seed: 's4',
      setupActions: [],
    };
    expect(() =>
      fastForwardPlaytestScenario(
        testDef as GameDefinition<TestState, GameAction, TestView>,
        wrongGameScenario,
      ),
    ).toThrow(/scenario-toy.*other-game/);
  });
});
