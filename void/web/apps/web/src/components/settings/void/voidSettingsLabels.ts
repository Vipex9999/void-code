// The names of the settings menu: its areas, its tabs, and the headings of sections that stand on another page than in
// T3 Code. Each has a context, so that it gets its own German where T3 Code calls something else by the same English
// word ("Archive" is a verb there).
import { msg, type Msg } from "gt-react";

import type { VoidAreaId, VoidTabPath } from "./voidSettingsPlaces";

export const VOID_AREA_LABELS: Readonly<Record<VoidAreaId, string | Msg>> = {
  general: msg({ context: "settings area" })`General`,
  appearance: msg({ context: "settings area" })`Appearance`,
  chat: msg({ context: "settings area" })`Chat`,
  agents: msg({ context: "settings area" })`Agents`,
  projects: msg({ context: "settings area" })`Projects & Git`,
  connections: msg({ context: "settings area" })`Connections`,
  system: msg({ context: "settings area" })`System`,
};

export const VOID_TAB_LABELS: Readonly<Record<VoidTabPath, string | Msg>> = {
  "/settings/general": msg({ context: "settings tab" })`Basics`,
  "/settings/keybindings": msg({ context: "settings tab" })`Keyboard shortcuts`,
  "/settings/voice": msg({ context: "settings tab" })`Voice`,
  "/settings/snap-shot": msg({ context: "settings tab" })`SnapShots`,
  "/settings/appearance": msg({ context: "settings tab" })`Theme`,
  "/settings/typography": msg({ context: "settings tab" })`Fonts`,
  "/settings/sidebar": msg({ context: "settings tab" })`Sidebar`,
  "/settings/chat": msg({ context: "settings tab" })`Input & display`,
  "/settings/threads": msg({ context: "settings tab" })`Threads`,
  "/settings/token-optimizer": msg({ context: "settings tab" })`Usage display`,
  "/settings/archived": msg({ context: "settings tab" })`Archive`,
  "/settings/providers": msg({ context: "settings tab" })`Providers`,
  "/settings/models": msg({ context: "settings tab" })`Model & permissions`,
  "/settings/skills": msg({ context: "settings tab" })`Skills & plugins`,
  "/settings/browser": msg({ context: "settings tab" })`Browser`,
  "/settings/computer-use": msg({ context: "settings tab" })`Computer Use`,
  "/settings/scheduled-tasks": msg({ context: "settings tab" })`Scheduled tasks`,
  "/settings/devices": msg({ context: "settings tab" })`Test devices`,
  "/settings/tools": msg({ context: "settings tab" })`MCP servers`,
  "/settings/projects": msg({ context: "settings tab" })`Projects`,
  "/settings/worktrees": msg({ context: "settings tab" })`Folders & worktrees`,
  "/settings/source-control": msg({ context: "settings tab" })`Git & issues`,
  "/settings/diffs": msg({ context: "settings tab" })`Diffs & pull requests`,
  "/settings/access": msg({ context: "settings tab" })`Sharing & access`,
  "/settings/connections": msg({ context: "settings tab" })`Other computers`,
  "/settings/telegram": msg({ context: "settings tab" })`Telegram Remote`,
  "/settings/cloud-sync": msg({ context: "settings tab" })`Cloud Sync`,
  "/settings/secrets": msg({ context: "settings tab" })`Secrets`,
  "/settings/maintenance": msg({ context: "settings tab" })`Maintenance`,
  "/settings/labs": msg({ context: "settings tab" })`Experiments`,
  "/settings/void-about": msg({ context: "settings tab" })`About Void Code`,
};

/** Headings for a part of a section of T3 Code's that stands apart from the rest of it. */
export const VOID_SECTION_TITLES = {
  closing: msg({ context: "settings section" })`Window & quitting`,
  threadRows: msg({ context: "settings section" })`Thread rows`,
  chatDisplay: msg({ context: "settings section" })`Display in the chat`,
  usageBars: msg({ context: "settings section" })`Usage bars`,
  phone: msg({ context: "settings section" })`Phone`,
} as const satisfies Readonly<Record<string, string | Msg>>;

/** Everyday words by which one looks for a setting of T3 Code's, where its own search terms have none, by search id. */
export const VOID_MORE_TERMS: Readonly<Partial<Record<string, string | Msg>>> = {
  "keep-running-in-tray": msg("tray icon taskbar close x button keep open stay on"),
  "quit-confirmation": msg("close app window quit by accident"),
  "keep-awake-while-agents-work": msg("sleep mode standby hibernate energy saving overnight"),
  "thread-notifications": msg("notify message ping silent mute"),
  "notifications-only-when-needed": msg("fewer notifications silent mute finished"),
  "resize-image-attachments": msg("picture photo size quality shrink full size"),
  archive: msg("search find old threads chats"),
};
