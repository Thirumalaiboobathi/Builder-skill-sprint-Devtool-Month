import { useStatusBoard } from '../hooks/useStatusBoard';
import { ConnectionDot } from './ConnectionDot';
import { RelativeTime } from './RelativeTime';
import { SummaryStrip } from './SummaryStrip';
import { ServerList } from './ServerList';

export function StatusBoard() {
  const { rows, connection, lastUpdatedAt } = useStatusBoard();
  const list = Object.values(rows);

  return (
    <div>
      <div className="board-header">
        <div className="board-header-top">
          <h1 className="board-title">Status Board</h1>
          <div className="board-meta mono tabular">
            <ConnectionDot state={connection} />
            <span>
              · {list.length} server{list.length === 1 ? '' : 's'} · updated <RelativeTime iso={lastUpdatedAt} />
            </span>
          </div>
        </div>
        <p className="board-subtitle">Real-time health of registered MCP servers. Probed every 60 seconds.</p>
      </div>

      <SummaryStrip rows={list} />
      <ServerList rows={rows} />
    </div>
  );
}
