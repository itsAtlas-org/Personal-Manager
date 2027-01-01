// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One page of Settings, by its id: what Settings shows beside its rail, and what setup takes its screens'
// settings from (onboarding/SettingsStep.tsx), so that both have the same controls.

import type { CalendarAsk } from "../../lib/calendarAsk";
import { AssistantSettings } from "../assistant/AssistantSettings";
import { BackupSettings } from "../BackupSettings";
import { ConnectorsSettings } from "../ConnectorsSettings";
import { LocalAiSettings } from "../localai/LocalAiSettings";
import { StorageSettings } from "../StorageSettings";
import { AccessibilitySettings } from "./AccessibilitySettings";
import { AiModelsSettings } from "./AiModelsSettings";
import { ConnectedApps } from "./ConnectedApps";
import { DataSecuritySettings } from "./DataSecuritySettings";
import { DeveloperSettings } from "./DeveloperSettings";
import { GeneralSettings } from "./GeneralSettings";
import { LookSettings } from "./LookSettings";
import type { SettingsFeatures, SettingsTab } from "./registry";
import { SearchSettings } from "./SearchSettings";
import type { IndexingSpeed } from "./useIndexingSpeed";
import { VoiceSettings } from "./VoiceSettings";

export interface SettingsPageProps {
  tab: SettingsTab;
  features: Pick<SettingsFeatures, "localAi" | "apps" | "voice">;
  indexing: IndexingSpeed;
  /** Go to another page, and to a place on it. */
  onTab: (tab: SettingsTab, place?: string) => void;
  /** Go to a place on this one. */
  onLocate?: (id: string) => void;
  onRunSetup: () => void;
  onOpenDev?: () => void;
  onOpenTeach?: () => void;
  onCalendar?: (ask: CalendarAsk) => void;
  onBetterFitChange?: () => void;
  /** Drawn in setup, where a pointer to another page of Settings has no place: that page's choices have a
   *  step of their own. */
  inSetup?: boolean;
}

export function SettingsPage({
  tab,
  features,
  indexing,
  onTab,
  onLocate,
  onRunSetup,
  onOpenDev,
  onOpenTeach,
  onCalendar,
  onBetterFitChange,
  inSetup = false,
}: SettingsPageProps) {
  switch (tab) {
    case "look":
      return (
        <LookSettings onOpenAccessibility={inSetup ? undefined : () => onTab("accessibility")} />
      );
    case "general":
      return <GeneralSettings onRunSetup={onRunSetup} />;
    case "accessibility":
      return <AccessibilitySettings />;
    case "ai":
      return <AiModelsSettings onOpenTeach={onOpenTeach} onOpenLocalAi={() => onTab("localai")} />;
    case "assistant":
      return (
        <AssistantSettings
          onCalendar={onCalendar}
          onOpenModels={() => onTab("ai", "sec-ai-route-assistant")}
        />
      );
    case "localai":
      return features.localAi ? (
        <LocalAiSettings
          onBetterFitChange={onBetterFitChange}
          onLocate={onLocate}
          onOpenAiModels={() => onTab("ai")}
        />
      ) : null;
    case "search":
      return <SearchSettings />;
    case "voice":
      return features.voice ? <VoiceSettings /> : null;
    case "connectors":
      return (
        <ConnectorsSettings
          indexingSpeed={indexing.speed}
          onChangeIndexingSpeed={(s) => void indexing.change(s)}
        />
      );
    case "apps":
      return features.apps ? <ConnectedApps offered /> : null;
    case "data":
      return <DataSecuritySettings />;
    case "backup":
      return <BackupSettings />;
    case "storage":
      return <StorageSettings onNavigate={(t) => onTab(t as SettingsTab)} />;
    case "developer":
      return <DeveloperSettings onOpenDev={onOpenDev} />;
  }
}
