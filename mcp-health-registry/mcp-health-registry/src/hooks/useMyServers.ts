import { useCallback, useEffect, useState } from 'react';
import { api } from 'aws-blocks';

export type MyServer = Awaited<ReturnType<typeof api.listMyServers>>[number];

export function useMyServers() {
  const [servers, setServers] = useState<MyServer[]>([]);
  const [loaded, setLoaded] = useState(false);

  const reload = useCallback(async () => {
    try {
      setServers(await api.listMyServers());
    } catch {
      // Not signed in as an owner (yet) — that's an expected state here,
      // not a real error. This hook is queried unconditionally at the App
      // level (it drives the Triage tab's enabled/disabled state), so it
      // must tolerate being called before auth resolves.
      setServers([]);
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  return { servers, loaded, reload };
}
