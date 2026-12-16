import React from 'react';
import { Link, useParams } from 'react-router-dom';
import { getPortalGame } from './game-registry.js';

export const PrototypeRoute: React.FC = () => {
  const { gameId } = useParams<{ gameId: string }>();
  const game = getPortalGame(gameId);

  if (!game) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-10">
        <div className="rounded-2xl border border-rose-500/40 bg-slate-900 p-6 text-slate-200">
          <h2 className="text-lg font-bold text-white">Prototype Not Found</h2>
          <p className="mt-1 text-sm text-slate-400">
            Unknown gameId: <code className="text-rose-300">{gameId ?? '(empty)'}</code>
          </p>
          <Link
            to="/"
            className="mt-4 inline-block rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white"
          >
            Back to Lobby
          </Link>
        </div>
      </div>
    );
  }

  const PrototypeComponent = game.PrototypeComponent;

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-5">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/80 px-4 py-2.5 text-xs">
        <div className="flex items-center gap-3">
          <Link to="/" className="font-semibold text-sky-400 hover:underline">
            ← Lobby
          </Link>
          <span className="text-slate-400">C1 Greybox Prototype · {game.title}</span>
        </div>
        <div className="flex items-center gap-2">
          <Link
            to={`/games/${game.gameId}?mode=solo`}
            className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
          >
            Open 2D Client
          </Link>
          <Link
            to={`/asset-manager/${game.gameId}`}
            className="rounded border border-slate-700 bg-slate-800 px-2.5 py-1 text-slate-200 hover:bg-slate-700"
          >
            Asset Manager
          </Link>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-800 bg-slate-100 p-2 text-slate-900">
        <PrototypeComponent />
      </div>
    </div>
  );
};
