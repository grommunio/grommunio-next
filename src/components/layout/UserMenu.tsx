// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Avatar, Box, Divider, IconButton, ListItemIcon, ListItemText, Menu, MenuItem, Tooltip, Typography } from "@mui/material";
import { Logout, ManageAccountsOutlined, OpenInNew, PersonAddAltOutlined } from "@mui/icons-material";
import { MouseEvent, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAppContext } from "../../azure/AppContext";
import { useTypeDispatch, useTypeSelector } from "../../store";
import { pushAlert } from "../../features/alerts/alertsSlice";
import getConfig from "../../config";
import { getMyPhoto } from "../../api/user";
import { avatarColor, initialsOf } from "../../utils";

const MICROSOFT_HOSTS = ["login.microsoftonline.com", "login.live.com"];

// Only Microsoft accounts have this page, other sign-in services get no link
export function accountPageUrl(authority: string): string | null {
  try {
    return MICROSOFT_HOSTS.includes(new URL(authority).hostname.toLowerCase()) ? "https://myaccount.microsoft.com/" : null;
  } catch {
    return null;
  }
}

const UserMenu = ({ onSettings }: { onSettings: () => void }) => {
  const { t } = useTranslation();
  const app = useAppContext();
  const dispatch = useTypeDispatch();
  const me = useTypeSelector(state => state.session.me);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);

  useEffect(() => {
    let revoked = false;
    let current: string | null = null;
    getMyPhoto().then(url => {
      if (revoked) {
        if (url) URL.revokeObjectURL(url);
        return;
      }
      current = url;
      setPhoto(url);
    }).catch(() => setPhoto(null));
    return () => {
      revoked = true;
      if (current) URL.revokeObjectURL(current);
    };
  }, [me.mail]);

  const signOut = () => {
    close();
    app.signOut().catch(err => {
      console.error(err);
      dispatch(pushAlert({ message: "Signing out did not work. Please try again.", severity: "error" }));
    });
  };

  const switchAccount = (homeAccountId?: string) => {
    close();
    app.switchAccount(homeAccountId).catch(err => {
      // Closing the sign-in window is not a failure
      if (err?.errorCode === "user_cancelled") return;
      console.error(err);
      dispatch(pushAlert({ message: "Switching the account did not work. Please try again.", severity: "error" }));
    });
  };

  const open = (e: MouseEvent<HTMLElement>) => setAnchor(e.currentTarget);
  const close = () => setAnchor(null);

  const name = me.displayName || "";
  const email = me.mail || me.userPrincipalName || "";
  const accountPage = accountPageUrl(getConfig().authority);

  return <>
    <Tooltip title={name || t("Account")}>
      <IconButton onClick={open} sx={{ p: 0.5 }} aria-label={t("Account")}>
        <Avatar src={photo || undefined} sx={{ width: 32, height: 32, bgcolor: avatarColor(email || name), fontSize: 13 }}>
          {initialsOf(name || email)}
        </Avatar>
      </IconButton>
    </Tooltip>
    <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={close} transformOrigin={{ horizontal: "right", vertical: "top" }} anchorOrigin={{ horizontal: "right", vertical: "bottom" }}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, px: 2, py: 1.5, minWidth: 260 }}>
        <Avatar src={photo || undefined} sx={{ width: 48, height: 48, bgcolor: avatarColor(email || name) }}>{initialsOf(name || email)}</Avatar>
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="subtitle2" noWrap>{name}</Typography>
          <Typography variant="body2" color="text.secondary" noWrap>{email}</Typography>
        </Box>
      </Box>
      <Divider />
      <MenuItem onClick={() => { close(); onSettings(); }}>
        <ListItemIcon><ManageAccountsOutlined fontSize="small" /></ListItemIcon>
        {t("Account settings")}
      </MenuItem>
      {accountPage && (
        <MenuItem component="a" href={accountPage} target="_blank" rel="noopener noreferrer" onClick={close}>
          <ListItemIcon><OpenInNew fontSize="small" /></ListItemIcon>
          {t("My Microsoft account")}
        </MenuItem>
      )}
      <Divider />
      {/* t("Switching the account did not work. Please try again.") */}
      {app.otherAccounts.map(account => (
        <MenuItem key={account.homeAccountId} onClick={() => switchAccount(account.homeAccountId)}>
          <ListItemIcon>
            <Avatar sx={{ width: 24, height: 24, bgcolor: avatarColor(account.username || account.name || ""), fontSize: 11 }}>{initialsOf(account.name || account.username)}</Avatar>
          </ListItemIcon>
          <ListItemText primary={account.name || account.username} secondary={account.name ? account.username : undefined} primaryTypographyProps={{ noWrap: true }} secondaryTypographyProps={{ noWrap: true }} />
        </MenuItem>
      ))}
      <MenuItem onClick={() => switchAccount()}>
        <ListItemIcon><PersonAddAltOutlined fontSize="small" /></ListItemIcon>
        {t("Sign in with another account")}
      </MenuItem>
      <Divider />
      {/* t("Signing out did not work. Please try again.") */}
      <MenuItem onClick={signOut}>
        <ListItemIcon><Logout fontSize="small" /></ListItemIcon>
        {t("Sign out")}
      </MenuItem>
    </Menu>
  </>;
};

export default UserMenu;
