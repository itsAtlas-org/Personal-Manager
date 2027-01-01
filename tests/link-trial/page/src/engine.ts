// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the page asks of the engine (../../engine), and what the engine tells it.

export type Phase = "paused" | "looking" | "met" | "open" | "stopped";
export type Policy = "direct_only" | "relay_allowed";
export type WayId = "iroh" | "iroh_alone" | "iroh_alone_turned" | "web_rtc";
export type Why =
  | "helper_unreachable"
  | "other_away"
  | "no_direct_path"
  | "direct_path_lost"
  | "dropped"
  | "other_paused"
  | "version"
  | "refused"
  | "invite_expired";

export interface Status {
  phase: Phase;
  route: "direct" | "relay" | null;
  family: "v4" | "v6" | null;
  why: Why | null;
  policy: Policy | null;
}

export interface Checkup {
  online: boolean;
  udp: boolean;
  ipv4: boolean;
  ipv6: boolean;
  changing_doors: boolean | null;
  relay: string | null;
  relay_ms: number | null;
  addresses: number;
}

export interface Measured {
  ping_best: number;
  ping_usual: number;
  ping_slow: number;
  mbps_out: number;
  mbps_in: number;
}

export interface WayResult {
  way: WayId;
  connect_ms: number | null;
  measured: Measured | null;
  fault: string | null;
}

export interface Side {
  system: string;
  network: Checkup | null;
  relayed: number;
  first_ms: number | null;
}

export interface Held {
  minutes: number;
  minutes_open: number;
  longest_minutes: number;
  drops: number;
  return_usual: number | null;
  return_worst: number | null;
  reasons: Why[];
  ping_usual: number | null;
}

export interface Report {
  host: Side;
  guest: Side;
  policy: Policy | null;
  status: Status | null;
  ways: WayResult[];
  held: Held;
}

export type Note =
  | { type: "status"; status: Status }
  | { type: "paired"; check_number: string }
  | { type: "step"; way: WayId | null }
  | { type: "report"; report: Report }
  | { type: "failed"; text: string };

/** How things are right now, asked for once a second. */
export interface Now {
  status: Status;
  rtt_ms: number | null;
  /** Bytes that passed the helper while content was let through directly only. */
  relayed: number;
  held: Held;
}

export interface Engine {
  /** Returns the code for the other person. */
  host(policy: Policy): Promise<string>;
  join(code: string, policy: Policy): Promise<void>;
  onNote(hear: (note: Note) => void): void;
  onDoc(hear: (body: Uint8Array) => void): void;
  sendDoc(channel: "live" | "bulk", body: Uint8Array): Promise<void>;
  measure(): Promise<void>;
  setPolicy(policy: Policy): Promise<void>;
  setOffline(offline: boolean): Promise<void>;
  now(): Promise<Now>;
  /** Writes the results to the Downloads folder and says where. */
  save(text: string): Promise<string>;
}
