import { createContext } from "react";

/** Set only on transcripts with an editable composer for this conversation. */
export const CommandDraft = createContext<{
	id: string;
	viaParent?: boolean;
} | null>(null);
