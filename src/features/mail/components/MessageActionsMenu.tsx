// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Divider, ListItemIcon, ListItemText, Menu, MenuItem } from "@mui/material";
import {
  ArchiveOutlined, Block, ContentCopy, DeleteForeverOutlined, DeleteOutline, DraftsOutlined, DriveFileMoveOutlined,
  FileDownloadOutlined, Flag, FlagOutlined, Forward, LabelOutlined, MailOutline, PersonAddAltOutlined, PersonSearchOutlined, PriorityHigh, Print, PushPin,
  PushPinOutlined, ReportGmailerrorredOutlined, Reply, ReplyAll, Code, Inbox, RuleFolderOutlined, RuleOutlined, SwapHoriz, CleaningServicesOutlined, OpenInNew,
  Star, StarBorder, AttachEmailOutlined, EventOutlined, TaskAltOutlined, ChromeReaderModeOutlined,
} from "@mui/icons-material";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import useMailActions from "../useMailActions";
import MoveToMenu from "./MoveToMenu";
import CategoryMenu from "./CategoryMenu";
import FlagMenu from "./FlagMenu";
import SweepDialog from "./SweepDialog";
import CreateEventDialog from "./CreateEventDialog";
import ImmersiveReader from "./ImmersiveReader";
import ConfirmDialog from "../../../components/common/ConfirmDialog";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import { selectOwnAddress, toggleFavoritePerson } from "../mailSlice";
import { popoutKind } from "../utils";
import { newRuleRequested } from "../../settings/settingsSlice";
import { NewContactDialog, useCanAddContact } from "../../contacts/components/AddToContacts";
import { backendOffers } from "../../calendar/account";

type MessageActionsMenuProps = {
  ids: string[];
  anchorEl?: HTMLElement | null;
  anchorPosition?: { top: number; left: number };
  open: boolean;
  onClose: () => void;
  // for printing
  bodyHtml?: string;
  compact?: boolean;
  // Runs a search for the sender's mail
  onFindFromSender?: (address: string) => void;
};

type SubMenu = "move" | "copy" | "categories" | "rule" | "flag";

const MessageActionsMenu = ({ ids, anchorEl, anchorPosition, open, onClose, bodyHtml, compact, onFindFromSender }: MessageActionsMenuProps) => {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const actions = useMailActions(ids);
  // The main menu closes (and its ids may be cleared) before a sub menu opens
  const [subIds, setSubIds] = useState<string[]>([]);
  const subActions = useMailActions(subIds);
  const pinned = useTypeSelector(state => state.mail.pinned);
  const focusedInbox = useTypeSelector(state => state.mail.prefs.focusedInbox);
  const ownAddress = useTypeSelector(selectOwnAddress);
  const [sub, setSub] = useState<SubMenu | null>(null);
  const [subAnchor, setSubAnchor] = useState<{ top: number; left: number } | undefined>(undefined);
  const [blocking, setBlocking] = useState(false);
  const [sweeping, setSweeping] = useState(false);
  const [creatingEvent, setCreatingEvent] = useState(false);
  const [reading, setReading] = useState(false);
  const [newContact, setNewContact] = useState<{ name?: string | null; address: string } | null>(null);

  const single = ids.length === 1;
  const isPinned = single && pinned.includes(ids[0]);
  // Rules and overrides are per sender
  const sender = single ? actions.first?.from?.emailAddress?.address || undefined : undefined;
  const foreignSender = sender && sender.toLowerCase() !== ownAddress?.toLowerCase() ? sender : undefined;
  const favoriteSender = useTypeSelector(state => Boolean(foreignSender) &&
    state.mail.favoritePeople.some(p => p.address.toLowerCase() === foreignSender!.toLowerCase()));
  const canAddSender = useCanAddContact(foreignSender);
  const otherTab = actions.first?.inferenceClassification === "other" ? "focused" : "other";
  const canClassify = focusedInbox && actions.isInbox;

  const run = (fn: () => void) => () => { fn(); onClose(); };

  const openSub = (type: SubMenu) => (e: React.MouseEvent<HTMLElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setSubAnchor({ top: rect.top, left: rect.right });
    setSubIds(ids);
    setSub(type);
    onClose();
  };

  return <>
    <Menu
      anchorEl={anchorEl}
      anchorReference={anchorPosition ? "anchorPosition" : "anchorEl"}
      anchorPosition={anchorPosition}
      open={open && ids.length > 0}
      onClose={onClose}
      MenuListProps={{ dense: true }}
    >
      {/* Arrays instead of fragments: MenuList needs direct children for keyboard focus */}
      {single && !compact ? [
        <MenuItem key="reply" onClick={run(actions.reply)}><ListItemIcon><Reply fontSize="small" /></ListItemIcon><ListItemText>{t("Reply")}</ListItemText></MenuItem>,
        <MenuItem key="replyAll" onClick={run(actions.replyAll)}><ListItemIcon><ReplyAll fontSize="small" /></ListItemIcon><ListItemText>{t("Reply all")}</ListItemText></MenuItem>,
        <MenuItem key="forward" onClick={run(actions.forward)}><ListItemIcon><Forward fontSize="small" /></ListItemIcon><ListItemText>{t("Forward")}</ListItemText></MenuItem>,
        <Divider key="d0" />,
      ] : null}
      {!actions.first?.isDraft && (
        <MenuItem onClick={run(actions.forwardAsAttachment)}>
          <ListItemIcon><AttachEmailOutlined fontSize="small" /></ListItemIcon>
          <ListItemText>{t("Forward as attachment")}</ListItemText>
        </MenuItem>
      )}
      <MenuItem onClick={run(() => actions.remove())}>
        <ListItemIcon><DeleteOutline fontSize="small" /></ListItemIcon>
        <ListItemText>{actions.isDeletedFolder ? t("Delete permanently") : t("Delete")}</ListItemText>
      </MenuItem>
      {!actions.isDeletedFolder && (
        <MenuItem onClick={run(() => actions.remove(true))}>
          <ListItemIcon><DeleteForeverOutlined fontSize="small" /></ListItemIcon>
          <ListItemText>{t("Delete permanently")}</ListItemText>
        </MenuItem>
      )}
      <MenuItem onClick={run(actions.archive)}><ListItemIcon><ArchiveOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Archive")}</ListItemText></MenuItem>
      <MenuItem onClick={run(actions.junk)}>
        <ListItemIcon>{actions.isJunkFolder ? <Inbox fontSize="small" /> : <ReportGmailerrorredOutlined fontSize="small" />}</ListItemIcon>
        <ListItemText>{actions.isJunkFolder ? t("Not junk") : t("Mark as junk")}</ListItemText>
      </MenuItem>
      <MenuItem onClick={openSub("move")}><ListItemIcon><DriveFileMoveOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Move to…")}</ListItemText></MenuItem>
      <MenuItem onClick={openSub("copy")}><ListItemIcon><ContentCopy fontSize="small" /></ListItemIcon><ListItemText>{t("Copy to…")}</ListItemText></MenuItem>
      {canClassify ? [
        <MenuItem key="classify" onClick={run(() => actions.classify(otherTab))}>
          <ListItemIcon><SwapHoriz fontSize="small" /></ListItemIcon>
          <ListItemText>{otherTab === "focused" ? t("Move to Focused") : t("Move to Other")}</ListItemText>
        </MenuItem>,
        foreignSender && backendOffers("inferenceOverrides") ? (
          <MenuItem key="classifyAlways" onClick={run(() => actions.classify(otherTab, true))}>
            <ListItemIcon />
            <ListItemText>{otherTab === "focused" ? t("Always move to Focused") : t("Always move to Other")}</ListItemText>
          </MenuItem>
        ) : null,
      ] : null}
      <Divider />
      <MenuItem onClick={run(actions.toggleRead)}>
        <ListItemIcon>{actions.allRead ? <MailOutline fontSize="small" /> : <DraftsOutlined fontSize="small" />}</ListItemIcon>
        <ListItemText>{actions.allRead ? t("Mark as unread") : t("Mark as read")}</ListItemText>
      </MenuItem>
      <MenuItem onClick={openSub("flag")}>
        <ListItemIcon>{actions.allFlagged ? <Flag fontSize="small" color="error" /> : <FlagOutlined fontSize="small" />}</ListItemIcon>
        <ListItemText>{t("Flag")}</ListItemText>
      </MenuItem>
      <MenuItem onClick={openSub("categories")}><ListItemIcon><LabelOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Categorize")}</ListItemText></MenuItem>
      {single && (
        <MenuItem onClick={run(actions.togglePin)}>
          <ListItemIcon>{isPinned ? <PushPin fontSize="small" /> : <PushPinOutlined fontSize="small" />}</ListItemIcon>
          <ListItemText>{isPinned ? t("Unpin") : t("Pin")}</ListItemText>
        </MenuItem>
      )}
      <MenuItem onClick={run(() => actions.setImportance(actions.first?.importance === "high" ? "normal" : "high"))}>
        <ListItemIcon><PriorityHigh fontSize="small" /></ListItemIcon>
        <ListItemText>{actions.first?.importance === "high" ? t("Normal importance") : t("High importance")}</ListItemText>
      </MenuItem>
      {foreignSender ? [
        <Divider key="d1" />,
        onFindFromSender ? (
          <MenuItem key="find" onClick={run(() => onFindFromSender(foreignSender))}>
            <ListItemIcon><PersonSearchOutlined fontSize="small" /></ListItemIcon>
            <ListItemText>{t("Find messages from sender")}</ListItemText>
          </MenuItem>
        ) : null,
        <MenuItem key="favorite" onClick={run(() => dispatch(toggleFavoritePerson({ name: actions.first?.from?.emailAddress?.name || foreignSender, address: foreignSender })))}>
          <ListItemIcon>{favoriteSender ? <Star fontSize="small" /> : <StarBorder fontSize="small" />}</ListItemIcon>
          <ListItemText>{favoriteSender ? t("Remove sender from favorites") : t("Add sender to favorites")}</ListItemText>
        </MenuItem>,
        canAddSender ? (
          <MenuItem key="contact" onClick={run(() => setNewContact({ name: actions.first?.from?.emailAddress?.name, address: foreignSender }))}>
            <ListItemIcon><PersonAddAltOutlined fontSize="small" /></ListItemIcon>
            <ListItemText>{t("Add sender to contacts")}</ListItemText>
          </MenuItem>
        ) : null,
        <MenuItem key="rule" onClick={openSub("rule")}>
          <ListItemIcon><RuleFolderOutlined fontSize="small" /></ListItemIcon>
          <ListItemText>{t("Always move messages from sender…")}</ListItemText>
        </MenuItem>,
        // The settings only exist in the main window
        !popoutKind(window.location.search) ? (
          <MenuItem key="newRule" onClick={run(() => dispatch(newRuleRequested({ senderContains: [foreignSender] })))}>
            <ListItemIcon><RuleOutlined fontSize="small" /></ListItemIcon>
            <ListItemText>{t("Create rule…")}</ListItemText>
          </MenuItem>
        ) : null,
        <MenuItem key="sweep" onClick={() => { setSubIds(ids); setSweeping(true); onClose(); }}>
          <ListItemIcon><CleaningServicesOutlined fontSize="small" /></ListItemIcon>
          <ListItemText>{t("Sweep…")}</ListItemText>
        </MenuItem>,
        <MenuItem key="block" onClick={() => { setSubIds(ids); setBlocking(true); onClose(); }}>
          <ListItemIcon><Block fontSize="small" /></ListItemIcon>
          <ListItemText>{t("Block sender")}</ListItemText>
        </MenuItem>,
      ] : null}
      {single ? [
        <Divider key="d2" />,
        <MenuItem key="event" onClick={() => { setSubIds(ids); setCreatingEvent(true); onClose(); }}>
          <ListItemIcon><EventOutlined fontSize="small" /></ListItemIcon>
          <ListItemText>{t("Create event")}</ListItemText>
        </MenuItem>,
        <MenuItem key="task" onClick={run(actions.createTask)}><ListItemIcon><TaskAltOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Create task")}</ListItemText></MenuItem>,
        <MenuItem key="reader" onClick={() => { setSubIds(ids); setReading(true); onClose(); }}>
          <ListItemIcon><ChromeReaderModeOutlined fontSize="small" /></ListItemIcon>
          <ListItemText>{t("Show in immersive reader")}</ListItemText>
        </MenuItem>,
        <Divider key="d3" />,
        !actions.first?.isDraft && !popoutKind(window.location.search) ? (
          <MenuItem key="window" onClick={run(actions.openWindow)}><ListItemIcon><OpenInNew fontSize="small" /></ListItemIcon><ListItemText>{t("Open in new window")}</ListItemText></MenuItem>
        ) : null,
        <MenuItem key="download" onClick={run(actions.download)}><ListItemIcon><FileDownloadOutlined fontSize="small" /></ListItemIcon><ListItemText>{t("Download")}</ListItemText></MenuItem>,
        bodyHtml !== undefined ? <MenuItem key="print" onClick={run(() => actions.print(bodyHtml))}><ListItemIcon><Print fontSize="small" /></ListItemIcon><ListItemText>{t("Print")}</ListItemText></MenuItem> : null,
        <MenuItem key="source" onClick={run(actions.viewSource)}><ListItemIcon><Code fontSize="small" /></ListItemIcon><ListItemText>{t("View message source")}</ListItemText></MenuItem>,
      ] : null}
    </Menu>
    <MoveToMenu
      anchorEl={null}
      anchorPosition={subAnchor}
      open={sub === "move" || sub === "copy" || sub === "rule"}
      onClose={() => setSub(null)}
      title={sub === "copy" ? t("Copy to") : sub === "rule" ? t("Always move to") : t("Move to")}
      excludeId={sub === "rule" ? undefined : subActions.first?.parentFolderId || undefined}
      onSelect={folder => sub === "copy" ? subActions.copy(folder.id!) : sub === "rule" ? subActions.alwaysMoveFromSender(folder.id!) : subActions.move(folder.id!)}
      onNewFolder={sub === "move" ? subActions.moveToNewFolder : undefined}
    />
    <CategoryMenu
      anchorEl={null}
      anchorPosition={subAnchor}
      open={sub === "categories"}
      onClose={() => setSub(null)}
      applied={subActions.appliedCategories}
      onToggle={subActions.toggleCategory}
      onClear={subActions.clearCategories}
    />
    <FlagMenu
      anchorEl={null}
      anchorPosition={subAnchor}
      open={sub === "flag"}
      onClose={() => setSub(null)}
      active={subActions.anyFlagSet}
      onSelect={subActions.setFlag}
    />
    <ConfirmDialog
      open={blocking}
      title={t("Block sender")}
      description={t("Messages from {{sender}} will be moved to Junk Email from now on.", { sender: subActions.first?.from?.emailAddress?.address })}
      confirmLabel={t("Block")}
      destructive
      onConfirm={subActions.blockSender}
      onClose={() => setBlocking(false)}
    />
    <SweepDialog open={sweeping} onClose={() => setSweeping(false)} message={subActions.first} />
    <CreateEventDialog open={creatingEvent} onClose={() => setCreatingEvent(false)} message={subActions.first} />
    {newContact && <NewContactDialog name={newContact.name} address={newContact.address} onClose={() => setNewContact(null)} />}
    <ImmersiveReader open={reading} onClose={() => setReading(false)} messageId={subIds[0]} />
  </>;
};

export default MessageActionsMenu;
