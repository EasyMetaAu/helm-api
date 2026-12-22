import { writable } from 'svelte/store';

/**
 * The name of the memory space or key whose page is open on /memory, or null on the list.
 * The memory page sets it while a record is open; the layout reads it for the header
 * breadcrumb ("Memory › agentcrew").
 */
export const memoryRecordName = writable<string | null>(null);
