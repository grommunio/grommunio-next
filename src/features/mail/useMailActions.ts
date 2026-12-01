// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { useCallback, useMemo } from "react";
import { shallowEqual } from "react-redux";
import { useTranslation } from "react-i18next";
import type { Message, OutlookCategory } from "microsoft-graph";
import store, { useTypeDispatch, useTypeSelector } from "../../store";
import {
  addDraftAttachments, classifyMessages, copyMessages, createFolder, findFolder, isInDeletedItems, moveMessages, requestDelete, startCompose, togglePinned,
  updateMessages, findWellKnownFolder,
} from "./mailSlice";
import { pushAlertStack } from "../../features/alerts/alertsSlice";
import { createTaskFromMessage, getMessageMime, getMessageSource } from "../../api/messages";
import { createMessageRule } from "../../api/rules";
import { buildPrintDocument, downloadBlob, emlFileName, flagForPreset, folderSlug, isFlagSet, messageLink, openPopout, printHtml } from "./utils";
import type { FlagPreset, Inference } from "./types";
import { groupByCategories } from "./categories";
import { senderRule } from "../settings/rules";

// Shared by toolbar, context menu and shortcuts
export default function useMailActions(ids: string[]) {
  const { t } = useTranslation();
  const dispatch = useTypeDispatch();
  const folders = useTypeSelector(state => state.mail.folders);
  // Select only the targets, the whole map changes on every message update
  const targets = useTypeSelector(state => ids.map(id => state.mail.messages[id]).filter(Boolean) as Message[], shallowEqual);
  const first = targets[0];

  const allRead = targets.length > 0 && targets.every(m => m.isRead);
  const allFlagged = targets.length > 0 && targets.every(m => m.flag?.flagStatus === "flagged");
  const allComplete = targets.length > 0 && targets.every(m => m.flag?.flagStatus === "complete");
  const anyFlagSet = targets.some(isFlagSet);
  const appliedCategories = useMemo(() => {
    if (targets.length === 0) return [];
    return (targets[0].categories || []).filter(c => targets.every(m => m.categories?.includes(c)));
  }, [targets]);

  const wellKnown = (name: Parameters<typeof findWellKnownFolder>[1]) => findWellKnownFolder(folders, name)?.id;

  const remove = useCallback((permanent = false) => {
    if (ids.length) dispatch(requestDelete(ids, permanent));
  }, [dispatch, ids]);

  const archive = useCallback(() => {
    const archiveId = wellKnown("archive");
    if (!archiveId) {
      // t("This mailbox has no archive folder")
      dispatch(pushAlertStack({ message: "This mailbox has no archive folder", severity: "warning" }));
      return;
    }
    if (ids.length) dispatch(moveMessages({ ids, destinationId: archiveId }));
  }, [dispatch, ids, folders]);

  const junk = useCallback(() => {
    const inJunk = first?.parentFolderId && first.parentFolderId === wellKnown("junkemail");
    const destination = inJunk ? wellKnown("inbox") : wellKnown("junkemail");
    if (destination && ids.length) dispatch(moveMessages({ ids, destinationId: destination }));
  }, [dispatch, ids, folders, first]);

  const move = useCallback((destinationId: string) => {
    if (ids.length) dispatch(moveMessages({ ids, destinationId }));
  }, [dispatch, ids]);

  const copy = useCallback((destinationId: string) => {
    if (ids.length) dispatch(copyMessages({ ids, destinationId }));
  }, [dispatch, ids]);

  const moveToNewFolder = useCallback(async (displayName: string) => {
    const result = await dispatch(createFolder({ displayName }));
    if (createFolder.fulfilled.match(result) && result.payload.folder.id) {
      dispatch(moveMessages({ ids, destinationId: result.payload.folder.id }));
    }
  }, [dispatch, ids]);

  const setRead = useCallback((isRead: boolean) => {
    const changed = targets.filter(m => Boolean(m.isRead) !== isRead).map(m => m.id!);
    if (changed.length) dispatch(updateMessages({ ids: changed, props: { isRead } }));
  }, [dispatch, targets]);

  const toggleRead = useCallback(() => setRead(!allRead), [setRead, allRead]);

  const setFlag = useCallback((preset: FlagPreset) => {
    if (ids.length) dispatch(updateMessages({ ids, props: { flag: flagForPreset(preset) } }));
  }, [dispatch, ids]);

  const toggleFlag = useCallback(() => setFlag(allFlagged || allComplete ? "clear" : "noDate"), [setFlag, allFlagged, allComplete]);

  const toggleCategory = useCallback((category: OutlookCategory) => {
    const name = category.displayName || "";
    const remove = appliedCategories.includes(name);
    // One request per resulting set, so a large selection goes out as a batch
    groupByCategories(targets, name, remove).forEach(group => dispatch(updateMessages({ ids: group.ids, props: { categories: group.categories } })));
  }, [dispatch, targets, appliedCategories]);

  const clearCategories = useCallback(() => {
    if (ids.length) dispatch(updateMessages({ ids, props: { categories: [] } }));
  }, [dispatch, ids]);

  const togglePin = useCallback(() => {
    ids.forEach(id => dispatch(togglePinned(id)));
  }, [dispatch, ids]);

  const setImportance = useCallback((importance: "high" | "normal" | "low") => {
    if (ids.length) dispatch(updateMessages({ ids, props: { importance } }));
  }, [dispatch, ids]);

  const reply = useCallback(() => { if (first?.id) dispatch(startCompose({ mode: "reply", originalId: first.id })); }, [dispatch, first]);
  const replyAll = useCallback(() => { if (first?.id) dispatch(startCompose({ mode: "replyAll", originalId: first.id })); }, [dispatch, first]);
  const forward = useCallback(() => { if (first?.id) dispatch(startCompose({ mode: "forward", originalId: first.id })); }, [dispatch, first]);

  // The messages travel whole, as .eml files on a new message
  const forwardAsAttachment = useCallback(async () => {
    if (!targets.length) return;
    try {
      const files = await Promise.all(targets.map(async m => new File([await getMessageMime(m.id!)], emlFileName(m.subject), { type: "message/rfc822" })));
      const previous = store.getState().mail.compose?.key;
      await dispatch(startCompose({ mode: "new", subject: targets.length === 1 ? `FW: ${first?.subject || ""}` : "" }));
      const compose = store.getState().mail.compose;
      // What was being written could not be saved, so it stayed open
      if (!compose || compose.key === previous || compose.mode !== "new") return;
      dispatch(addDraftAttachments({ files, patch: {} }));
    } catch (err: any) {
      dispatch(pushAlertStack({ message: err?.message || String(err), severity: "error" }));
    }
  }, [dispatch, targets, first]);

  const createTask = useCallback(async () => {
    if (!first) return;
    try {
      const folder = findFolder(folders, first.parentFolderId || undefined);
      await createTaskFromMessage(first, messageLink(first, folder ? folderSlug(folder) : undefined));
      // t("Task created")
      dispatch(pushAlertStack({ message: "Task created", severity: "success" }));
    } catch (err: any) {
      dispatch(pushAlertStack({ message: err?.message || String(err), severity: "error" }));
    }
  }, [dispatch, first, folders]);

  const print = useCallback((bodyHtml: string) => {
    if (first) printHtml(buildPrintDocument(first, bodyHtml));
  }, [first]);

  const viewSource = useCallback(async () => {
    if (!first?.id) return;
    try {
      const source = await getMessageSource(first.id);
      const win = window.open("", "_blank");
      if (win) {
        win.document.write(`<pre style="white-space:pre-wrap;font:12px monospace;padding:16px">${source.replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c] as string))}</pre>`);
        win.document.title = first.subject || "Message source";
        win.document.close();
      }
    } catch (err: any) {
      dispatch(pushAlertStack({ message: err?.message || String(err), severity: "error" }));
    }
  }, [first, dispatch]);

  const download = useCallback(async () => {
    if (!first?.id) return;
    try {
      downloadBlob(await getMessageMime(first.id), emlFileName(first.subject));
    } catch (err: any) {
      dispatch(pushAlertStack({ message: err?.message || String(err), severity: "error" }));
    }
  }, [first, dispatch]);

  const openWindow = useCallback(() => {
    if (!first?.id) return;
    const folder = findFolder(folders, first.parentFolderId || undefined);
    if (!openPopout("message", folder ? folderSlug(folder) : "inbox", first.id)) {
      // t("The browser blocked the new window")
      dispatch(pushAlertStack({ message: "The browser blocked the new window", severity: "warning" }));
    }
  }, [dispatch, first, folders]);

  const classify = useCallback((classifyAs: Inference, always = false) => {
    if (ids.length) dispatch(classifyMessages({ ids, classifyAs, always }));
  }, [dispatch, ids]);

  const sender = first?.from?.emailAddress;

  // An inbox rule for the sender, and the targets go there right away
  const moveFromSender = useCallback(async (destinationId: string | undefined, displayName: string) => {
    if (!sender?.address || !destinationId) return;
    try {
      await createMessageRule(senderRule(sender.address, destinationId, displayName));
      const moved = targets.filter(m => m.parentFolderId !== destinationId).map(m => m.id!);
      if (moved.length) dispatch(moveMessages({ ids: moved, destinationId, silent: true }));
      // t("Messages from {{sender}} will be moved to {{folder}}")
      dispatch(pushAlertStack({
        message: "Messages from {{sender}} will be moved to {{folder}}",
        params: { sender: sender.address, folder: findFolder(folders, destinationId)?.displayName || "" },
        severity: "success",
      }));
    } catch (err: any) {
      dispatch(pushAlertStack({ message: err?.message || String(err), severity: "error" }));
    }
  }, [dispatch, sender, targets, folders]);

  const blockSender = useCallback(
    () => moveFromSender(wellKnown("junkemail"), t("Block {{sender}}", { sender: sender?.address })),
    [moveFromSender, sender, folders, t]);

  const alwaysMoveFromSender = useCallback(
    (destinationId: string) => moveFromSender(destinationId, t("Move messages from {{sender}}", { sender: sender?.address })),
    [moveFromSender, sender, t]);

  return {
    targets, first, allRead, allFlagged, allComplete, anyFlagSet, appliedCategories,
    remove, archive, junk, move, copy, moveToNewFolder, setRead, toggleRead, setFlag, toggleFlag,
    toggleCategory, clearCategories, togglePin, setImportance, reply, replyAll, forward, print, viewSource,
    download, openWindow, classify, forwardAsAttachment, createTask, blockSender, alwaysMoveFromSender,
    isInbox: Boolean(first?.parentFolderId && first.parentFolderId === wellKnown("inbox")),
    isJunkFolder: Boolean(first?.parentFolderId && first.parentFolderId === wellKnown("junkemail")),
    isDeletedFolder: isInDeletedItems(folders, first?.parentFolderId),
  };
}
