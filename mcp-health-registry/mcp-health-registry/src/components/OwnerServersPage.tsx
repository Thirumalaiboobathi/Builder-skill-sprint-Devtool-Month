import { RegisterServerCard } from './RegisterServerCard';
import { MyServersList } from './MyServersList';
import type { MyServer } from '../hooks/useMyServers';

export function OwnerServersPage({ servers, onServersChanged }: { servers: MyServer[]; onServersChanged: () => void }) {
  return (
    <div>
      <RegisterServerCard onRegistered={onServersChanged} />
      <h2 className="section-title">My servers</h2>
      <MyServersList servers={servers} onChanged={onServersChanged} />
    </div>
  );
}
