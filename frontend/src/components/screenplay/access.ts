// Whether the open screenplay is shared with you to view only.

import { createContext, useContext } from 'react';

export const ReadOnlyContext = createContext(false);
export const useReadOnly = () => useContext(ReadOnlyContext);
