// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Dialog, IconButton, InputAdornment, List, ListItemButton, ListItemIcon, ListItemText, ListSubheader, TextField, Typography, useMediaQuery } from "@mui/material";
import { AccountCircleOutlined, ArrowBack, Block, CalendarMonthOutlined, Close, ForwardToInboxOutlined, InboxOutlined, KeyboardOutlined, LabelOutlined, LanguageOutlined, NotificationsOutlined, PaletteOutlined, ReplyAllOutlined, RuleOutlined, Search, ViewSidebarOutlined, DrawOutlined } from "@mui/icons-material";
import { useTheme } from "@mui/material/styles";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { loadMailboxSettings, showSettings } from "../settingsSlice";
import { matchesSettingsSearch, SettingsPage } from "../pages";
import { useSettingsDialog, useSettingsUrl } from "../useSettingsDialog";
import { AccountSettings, AppearanceSettings, LanguageTimeSettings, NotificationSettings, ShortcutsHelp } from "./GeneralSettings";
import { AutoRepliesSettings, MailLayoutSettings, SignatureSettings } from "./MailSettings";
import { RulesSettings } from "./RulesSettings";
import { BlockedSendersSettings } from "./BlockedSendersSettings";
import { ForwardingSettings } from "./ForwardingSettings";
import { FocusedInboxSettings } from "./FocusedInboxSettings";
import { CalendarSettings } from "./CalendarSettings";
import { CategoriesSettings } from "./CategoriesSettings";
import { SaveHandler, UnsavedChangesContext, UnsavedChangesDialog } from "./UnsavedChanges";

// Dynamic translation keys, picked up by scripts/extractTranslations.py:
// t("General")
// t("Mail")
// t("Calendar")
// t("Appearance")
// t("Language and time")
// t("Notifications")
// t("Categories")
// t("Keyboard shortcuts")
// t("Account")
// t("Layout")
// t("Compose and reply")
// t("Rules")
// t("Blocked senders")
// t("Automatic replies")
// t("View and events")
// t("Forwarding")
// t("Focused Inbox")
// `sections` are the headings on the page, the search looks at them too
const NAV: Array<{ group: string; items: Array<{ key: SettingsPage; label: string; icon: JSX.Element; sections: string[] }> }> = [
  { group: "General", items: [
    { key: "appearance", label: "Appearance", icon: <PaletteOutlined fontSize="small" />, sections: ["Color mode", "Accent color"] },
    { key: "language", label: "Language and time", icon: <LanguageOutlined fontSize="small" />, sections: ["Language", "Time zone and formats"] },
    { key: "notifications", label: "Notifications", icon: <NotificationsOutlined fontSize="small" />, sections: ["Desktop notifications", "New mail", "Reminders"] },
    { key: "categories", label: "Categories", icon: <LabelOutlined fontSize="small" />, sections: [] },
    { key: "shortcuts", label: "Keyboard shortcuts", icon: <KeyboardOutlined fontSize="small" />, sections: [] },
    { key: "account", label: "Account", icon: <AccountCircleOutlined fontSize="small" />, sections: [] },
  ] },
  { group: "Mail", items: [
    { key: "mail-layout", label: "Layout", icon: <ViewSidebarOutlined fontSize="small" />, sections: ["Reading pane", "Message list", "Conversations", "Mark as read", "Deleting", "Privacy"] },
    { key: "mail-compose", label: "Compose and reply", icon: <DrawOutlined fontSize="small" />, sections: ["Email signature", "Default signatures", "Undo send"] },
    { key: "mail-rules", label: "Rules", icon: <RuleOutlined fontSize="small" />, sections: ["Inbox rules"] },
    { key: "mail-blocked", label: "Blocked senders", icon: <Block fontSize="small" />, sections: [] },
    { key: "mail-forwarding", label: "Forwarding", icon: <ForwardToInboxOutlined fontSize="small" />, sections: [] },
    { key: "mail-focused", label: "Focused Inbox", icon: <InboxOutlined fontSize="small" />, sections: [] },
    { key: "mail-autoreplies", label: "Automatic replies", icon: <ReplyAllOutlined fontSize="small" />, sections: [] },
  ] },
  { group: "Calendar", items: [
    { key: "calendar", label: "View and events", icon: <CalendarMonthOutlined fontSize="small" />, sections: ["Calendar appearance", "Working hours", "Events"] },
  ] },
];

const PAGES: Record<SettingsPage, () => JSX.Element> = {
  appearance: () => <AppearanceSettings />,
  language: () => <LanguageTimeSettings />,
  notifications: () => <NotificationSettings />,
  categories: () => <CategoriesSettings />,
  shortcuts: () => <ShortcutsHelp />,
  account: () => <AccountSettings />,
  "mail-layout": () => <MailLayoutSettings />,
  "mail-compose": () => <SignatureSettings />,
  "mail-rules": () => <RulesSettings />,
  "mail-blocked": () => <BlockedSendersSettings />,
  "mail-forwarding": () => <ForwardingSettings />,
  "mail-focused": () => <FocusedInboxSettings />,
  "mail-autoreplies": () => <AutoRepliesSettings />,
  calendar: () => <CalendarSettings />,
};

const SettingsDialog = () => {
  const { t } = useTranslation();
  const theme = useTheme();
  const dispatch = useTypeDispatch();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const { page: openPage, close: onClose } = useSettingsDialog();
  const browse = useTypeSelector(state => state.settings.dialogBrowse);
  const open = openPage !== null;
  // Stays on the page while the dialog fades out
  const shown = useRef<SettingsPage>(openPage || "appearance");
  if (openPage) shown.current = openPage;
  const page = shown.current;
  const [showNav, setShowNav] = useState(true);
  const [query, setQuery] = useState("");
  const loaded = useTypeSelector(state => state.settings.mailboxSettingsLoaded);
  useSettingsUrl();

  useEffect(() => { if (open) { setShowNav(browse); setQuery(""); } }, [open]);
  useEffect(() => { if (open && !loaded) dispatch(loadMailboxSettings()); }, [open]);

  // Set while the open page has edits that were not saved
  const unsaved = useRef<SaveHandler | null>(null);
  const registerUnsaved = useCallback((save: SaveHandler | null) => { unsaved.current = save; }, []);
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null);

  // Leaving a page unmounts it together with its form state
  const leave = (action: () => void) => {
    if (unsaved.current) setPendingLeave(() => action);
    else action();
  };
  const selectPage = (key: SettingsPage) => {
    if (key === page) setShowNav(false);
    else leave(() => { dispatch(showSettings(key)); setShowNav(false); });
  };
  const close = () => leave(onClose);

  const Page = PAGES[page];
  const current = NAV.flatMap(g => g.items).find(i => i.key === page);
  const groups = useMemo(() => NAV
    .map(group => ({ ...group, items: group.items.filter(item => matchesSettingsSearch(query, [group.group, item.label, ...item.sections].map(text => t(text)))) }))
    .filter(group => group.items.length > 0), [query, t]);

  return (
    <Dialog open={open} onClose={close} maxWidth="lg" fullWidth fullScreen={isMobile} PaperProps={{ "aria-label": t("Settings"), sx: { height: isMobile ? "100%" : "min(760px, 92vh)", display: "flex", flexDirection: "row", overflow: "hidden" } }}>
      {(!isMobile || showNav) && (
        <Box sx={{ width: isMobile ? "100%" : 240, flexShrink: 0, borderRight: isMobile ? 0 : 1, borderColor: "divider", bgcolor: "background.default", overflowY: "auto" }}>
          <Box sx={{ display: "flex", alignItems: "center", pl: 2, pr: isMobile ? 3 : 2, pt: isMobile ? 1.5 : 2, pb: 1 }}>
            <Typography variant="h6" sx={{ flex: 1 }}>{t("Settings")}</Typography>
            {isMobile && <IconButton onClick={close} aria-label={t("Close")}><Close /></IconButton>}
          </Box>
          <TextField
            size="small" fullWidth value={query} onChange={e => setQuery(e.target.value)} placeholder={t("Search settings")}
            inputProps={{ "aria-label": t("Search settings") }}
            InputProps={{
              startAdornment: <InputAdornment position="start"><Search fontSize="small" /></InputAdornment>,
              endAdornment: query ? <InputAdornment position="end"><IconButton size="small" edge="end" onClick={() => setQuery("")} aria-label={t("Clear")}><Close fontSize="small" /></IconButton></InputAdornment> : undefined,
            }}
            sx={{ px: 1.5, pb: 1 }}
          />
          <List dense disablePadding>
            {groups.map(group => (
              <Box key={group.group}>
                <ListSubheader disableSticky sx={{ bgcolor: "transparent", lineHeight: "32px" }}>{t(group.group)}</ListSubheader>
                {group.items.map(item => (
                  <ListItemButton key={item.key} selected={item.key === page} onClick={() => selectPage(item.key)} sx={{ mx: 1, borderRadius: 1.5 }}>
                    <ListItemIcon sx={{ minWidth: 32 }}>{item.icon}</ListItemIcon>
                    <ListItemText primary={t(item.label)} />
                  </ListItemButton>
                ))}
              </Box>
            ))}
          </List>
          {groups.length === 0 && <Typography variant="body2" color="text.secondary" sx={{ px: 2, py: 1 }}>{t("No settings found")}</Typography>}
        </Box>
      )}
      {(!isMobile || !showNav) && (
        <Box sx={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column" }}>
          <Box sx={{ display: "flex", alignItems: "center", px: 3, py: 1.5, borderBottom: 1, borderColor: "divider" }}>
            {isMobile && <IconButton onClick={() => leave(() => setShowNav(true))} sx={{ mr: 1 }} aria-label={t("Back")}><ArrowBack /></IconButton>}
            <Typography variant="h6" sx={{ flex: 1 }}>{current ? t(current.label) : ""}</Typography>
            <IconButton onClick={close} aria-label={t("Close")}><Close /></IconButton>
          </Box>
          <Box sx={{ flex: 1, overflowY: "auto", px: 3, py: 2.5 }}>
            <UnsavedChangesContext.Provider value={registerUnsaved}>
              <Page />
            </UnsavedChangesContext.Provider>
          </Box>
        </Box>
      )}
      <UnsavedChangesDialog
        open={Boolean(pendingLeave)}
        onSave={() => unsaved.current ? unsaved.current() : true}
        onDiscard={() => { pendingLeave?.(); setPendingLeave(null); }}
        onClose={() => setPendingLeave(null)}
      />
    </Dialog>
  );
};

export default SettingsDialog;
