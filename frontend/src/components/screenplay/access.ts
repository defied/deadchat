// Whether the open screenplay is shared with you to view only.

import { createContext, useContext } from 'react';

export const ReadOnlyContext = createContext(false);
export const useReadOnly = () => useContext(ReadOnlyContext);

/** Marks a text box as one you can comment on (highlight text in it). */
export const commentable = (key: string, label: string) => ({ 'data-comment-key': key, 'data-comment-label': label });
