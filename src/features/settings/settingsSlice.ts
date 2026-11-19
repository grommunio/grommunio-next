// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { createAsyncThunk, createSlice, PayloadAction } from "@reduxjs/toolkit";
import type { AutomaticRepliesSetting, InferenceClassificationOverride, InferenceClassificationType, MailboxSettings, MessageRule, MessageRulePredicates, WorkingHours } from "microsoft-graph";
import type { RootState } from "../../store";
import * as settingsApi from "../../api/settings";
import type { TimeZoneStandard } from "../../api/settings";
import * as rulesApi from "../../api/rules";
import { ApiError } from "../../api/graph";
import { browserLanguage, cachedLanguage } from "./language";
import type { SettingsPage } from "./pages";
import { workTimeChanges } from "./workingHours";
import { updateCalendarPrefs } from "../calendar/calendarSlice";
import { pushAlertStack } from "../../features/alerts/alertsSlice";
import { setMe } from "../session/sessionSlice";

const errorMessage = (err: unknown) => err instanceof ApiError || err instanceof Error ? err.message : String(err);
type ThunkApi = { state: RootState; rejectValue: string };

export type SettingsState = {
  // Follows the mailbox setting when available
  language: string;
  mailboxSettings: MailboxSettings;
  mailboxSettingsLoaded: boolean;
  mailboxSettingsLoading: boolean;
  // Mailbox pages must not save after a failed load
  mailboxSettingsError: string | null;
  rules: MessageRule[];
  rulesLoaded: boolean;
  rulesLoading: boolean;
  rulesError: string | null;
  timeZones: Array<{ alias: string; displayName: string }>;
  timeZoneStandard: TimeZoneStandard | null;
  languages: Array<{ locale: string; displayName: string }>;
  focusedOverrides: InferenceClassificationOverride[];
  focusedOverridesLoaded: boolean;
  // Open page of the settings dialog
  dialogPage: SettingsPage | null;
  // Opened without asking for a page: phones start with the list of pages
  dialogBrowse: boolean;
  // Conditions for a rule about to be created, the rules page opens its editor with them
  rulePreset: MessageRulePredicates | null;
};

// The calendar shades the working hours of the mailbox, not what this browser stored last
const syncWorkTime = (hours: WorkingHours | null | undefined, { dispatch, getState }: { dispatch: (action: ReturnType<typeof updateCalendarPrefs>) => unknown; getState: () => RootState }) => {
  const changes = workTimeChanges(getState().calendar.prefs, hours);
  if (changes) dispatch(updateCalendarPrefs(changes));
};

export const loadMailboxSettings = createAsyncThunk<MailboxSettings, void, ThunkApi>("settings/loadMailbox", async (_a, api) => {
  try {
    const settings = await settingsApi.getMailboxSettings();
    syncWorkTime(settings.workingHours, api);
    return settings;
  } catch (err) { return api.rejectWithValue(errorMessage(err)); }
}, { condition: (_a, { getState }) => !getState().settings.mailboxSettingsLoading });

// Toast keys, translated by AlertStack:
// t("Settings saved")
// t("Automatic replies updated")
export const saveMailboxSettings = createAsyncThunk<MailboxSettings, MailboxSettings, ThunkApi>("settings/saveMailbox", async (settings, { dispatch, rejectWithValue }) => {
  try {
    const result = await settingsApi.patchMailboxSettings(settings);
    dispatch(pushAlertStack({ message: "Settings saved", severity: "success" }));
    return result;
  } catch (err) { dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" })); return rejectWithValue(errorMessage(err)); }
});

export const saveAutomaticReplies = createAsyncThunk<MailboxSettings, AutomaticRepliesSetting, ThunkApi>("settings/saveAutoReplies", async (setting, { dispatch, rejectWithValue }) => {
  try {
    const result = await settingsApi.patchAutomaticReplies(setting);
    dispatch(pushAlertStack({ message: "Automatic replies updated", severity: "success" }));
    return result;
  } catch (err) { dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" })); return rejectWithValue(errorMessage(err)); }
});

export const saveWorkingHours = createAsyncThunk<MailboxSettings, WorkingHours, ThunkApi>("settings/saveWorkingHours", async (hours, { dispatch, getState, rejectWithValue }) => {
  try {
    const result = await settingsApi.patchWorkingHours(hours);
    syncWorkTime(result.workingHours || hours, { dispatch, getState });
    dispatch(pushAlertStack({ message: "Settings saved", severity: "success" }));
    return result;
  } catch (err) { dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" })); return rejectWithValue(errorMessage(err)); }
});

export const loadTimeZones = createAsyncThunk<Array<{ alias: string; displayName: string }>, TimeZoneStandard, ThunkApi>("settings/loadTimeZones", async (standard, { rejectWithValue }) => {
  try { return await settingsApi.getSupportedTimeZones(standard); } catch (err) { return rejectWithValue(errorMessage(err)); }
}, { condition: (standard, { getState }) => getState().settings.timeZoneStandard !== standard });

export const loadRules = createAsyncThunk<MessageRule[], void, ThunkApi>("settings/loadRules", async (_a, { dispatch, getState, rejectWithValue }) => {
  try { return await rulesApi.getMessageRules(); } catch (err) {
    // The first load fails visibly on the page itself
    if (getState().settings.rulesLoaded) dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" }));
    return rejectWithValue(errorMessage(err));
  }
});

export const createRule = createAsyncThunk<MessageRule, MessageRule, ThunkApi>("settings/createRule", async (rule, { dispatch, rejectWithValue }) => {
  try { return await rulesApi.createMessageRule(rule); } catch (err) { dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" })); return rejectWithValue(errorMessage(err)); }
});

export const updateRule = createAsyncThunk<MessageRule, { id: string; rule: Partial<MessageRule> }, ThunkApi>("settings/updateRule", async ({ id, rule }, { dispatch, rejectWithValue }) => {
  try { return await rulesApi.updateMessageRule(id, rule); } catch (err) { dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" })); return rejectWithValue(errorMessage(err)); }
});

export const deleteRule = createAsyncThunk<string, string, ThunkApi>("settings/deleteRule", async (id, { dispatch, rejectWithValue }) => {
  try { await rulesApi.deleteMessageRule(id); return id; } catch (err) { dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" })); return rejectWithValue(errorMessage(err)); }
});

export const loadFocusedOverrides = createAsyncThunk<InferenceClassificationOverride[], void, ThunkApi>("settings/loadFocusedOverrides", async (_a, { dispatch, rejectWithValue }) => {
  try { return await settingsApi.getFocusedOverrides(); } catch (err) { dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" })); return rejectWithValue(errorMessage(err)); }
});

export const saveFocusedOverride = createAsyncThunk<InferenceClassificationOverride, { address: string; classifyAs: InferenceClassificationType; name?: string }, ThunkApi>("settings/saveFocusedOverride", async ({ address, classifyAs, name }, { dispatch, rejectWithValue }) => {
  try { return await settingsApi.setFocusedOverride(address, classifyAs, name); } catch (err) { dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" })); return rejectWithValue(errorMessage(err)); }
});

export const deleteFocusedOverride = createAsyncThunk<string, string, ThunkApi>("settings/deleteFocusedOverride", async (id, { dispatch, rejectWithValue }) => {
  try { await settingsApi.deleteFocusedOverride(id); return id; } catch (err) { dispatch(pushAlertStack({ message: errorMessage(err), severity: "error" })); return rejectWithValue(errorMessage(err)); }
});

const initialState: SettingsState = {
  language: cachedLanguage() || browserLanguage() || "en-US",
  mailboxSettings: {},
  mailboxSettingsLoaded: false,
  mailboxSettingsLoading: false,
  mailboxSettingsError: null,
  rules: [],
  rulesLoaded: false,
  rulesLoading: false,
  rulesError: null,
  timeZones: [],
  timeZoneStandard: null,
  languages: [],
  focusedOverrides: [],
  focusedOverridesLoaded: false,
  dialogPage: null,
  dialogBrowse: false,
  rulePreset: null,
};

const settingsSlice = createSlice({
  name: "settings",
  initialState,
  reducers: {
    setLanguage(state, action: PayloadAction<string>) {
      state.language = action.payload;
      try { window.localStorage.setItem("lang", action.payload); } catch { /* not kept */ }
    },
    showSettings(state, action: PayloadAction<SettingsPage | null>) {
      state.dialogPage = action.payload;
      state.dialogBrowse = false;
      if (action.payload !== "mail-rules") state.rulePreset = null;
    },
    // Opens the rules page with the editor for a new rule
    newRuleRequested(state, action: PayloadAction<MessageRulePredicates>) {
      state.dialogPage = "mail-rules";
      state.dialogBrowse = false;
      state.rulePreset = action.payload;
    },
    rulePresetTaken(state) {
      state.rulePreset = null;
    },
    browseSettings(state, action: PayloadAction<SettingsPage>) {
      state.dialogPage = action.payload;
      state.dialogBrowse = true;
    },
  },
  extraReducers: builder => {
    builder
      // The profile brings a copy, so formats and automatic replies are known before the first view renders
      .addCase(setMe, (state, action) => {
        const settings = action.payload?.mailboxSettings;
        if (settings && !state.mailboxSettingsLoaded) state.mailboxSettings = settings;
      })
      .addCase(loadMailboxSettings.pending, state => { state.mailboxSettingsLoading = true; })
      .addCase(loadMailboxSettings.fulfilled, (state, action) => {
        state.mailboxSettings = action.payload;
        state.mailboxSettingsLoaded = true;
        state.mailboxSettingsLoading = false;
        state.mailboxSettingsError = null;
      })
      // Not marked as loaded, so the next attempt loads again
      .addCase(loadMailboxSettings.rejected, (state, action) => {
        state.mailboxSettingsLoading = false;
        state.mailboxSettingsError = action.payload || action.error.message || "Request failed";
      })
      .addCase(saveMailboxSettings.fulfilled, (state, action) => { state.mailboxSettings = { ...state.mailboxSettings, ...action.payload }; })
      .addCase(saveAutomaticReplies.fulfilled, (state, action) => { state.mailboxSettings = { ...state.mailboxSettings, ...action.payload }; })
      .addCase(saveWorkingHours.fulfilled, (state, action) => { state.mailboxSettings = { ...state.mailboxSettings, ...action.payload }; })
      .addCase(loadTimeZones.pending, (state, action) => { state.timeZoneStandard = action.meta.arg; })
      .addCase(loadTimeZones.fulfilled, (state, action) => { state.timeZones = action.payload; })
      .addCase(loadTimeZones.rejected, state => { state.timeZoneStandard = null; })
      .addCase(loadRules.pending, state => { state.rulesLoading = true; })
      .addCase(loadRules.fulfilled, (state, action) => {
        state.rules = [...action.payload].sort((a, b) => (a.sequence || 0) - (b.sequence || 0));
        state.rulesLoaded = true;
        state.rulesLoading = false;
        state.rulesError = null;
      })
      .addCase(loadRules.rejected, (state, action) => {
        state.rulesLoading = false;
        state.rulesError = action.payload || action.error.message || "Request failed";
      })
      .addCase(createRule.fulfilled, (state, action) => { state.rules.push(action.payload); })
      .addCase(updateRule.fulfilled, (state, action) => { state.rules = state.rules.map(r => r.id === action.payload.id ? { ...r, ...action.payload } : r); })
      .addCase(deleteRule.fulfilled, (state, action) => { state.rules = state.rules.filter(r => r.id !== action.payload); })
      .addCase(loadFocusedOverrides.fulfilled, (state, action) => { state.focusedOverrides = action.payload; state.focusedOverridesLoaded = true; })
      // The server answers with the existing override when the sender already had one
      .addCase(saveFocusedOverride.fulfilled, (state, action) => {
        const address = action.payload.senderEmailAddress?.address?.toLowerCase();
        state.focusedOverrides = [...state.focusedOverrides.filter(o => o.id !== action.payload.id && o.senderEmailAddress?.address?.toLowerCase() !== address), action.payload];
      })
      .addCase(deleteFocusedOverride.fulfilled, (state, action) => { state.focusedOverrides = state.focusedOverrides.filter(o => o.id !== action.payload); });
  },
});

export const { setLanguage, showSettings, browseSettings, newRuleRequested, rulePresetTaken } = settingsSlice.actions;
export default settingsSlice.reducer;
