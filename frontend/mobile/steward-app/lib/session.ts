import { useSyncExternalStore } from 'react';
import { session } from './api';

/** Signed in (with the name, and whether they are a steward), signed out, or still opening. */
export const useSession = () => useSyncExternalStore(session.subscribe, session.get);
