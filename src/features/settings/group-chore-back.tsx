import { createContext, useContext, useLayoutEffect } from 'react';

/** An editor displayed inside one group-settings route can have its own save-before-back handler. */
export const GroupChoreBack = createContext<((action: () => void) => () => void) | null>(null);

export function useGroupChoreBack(action?: () => void) {
  const register = useContext(GroupChoreBack);
  useLayoutEffect(() => {
    if (register && action) return register(action);
  }, [register, action]);
}
