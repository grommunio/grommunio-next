// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2024 grommunio GmbH

import { Box, Button, Checkbox, Chip, CircularProgress, Divider, IconButton, InputBase, ListItemIcon, ListItemText, Menu, MenuItem, TextField, Tooltip, Typography } from "@mui/material";
import { Add, ArrowBack, AttachFile, CalendarTodayOutlined, Check, Close, DeleteOutline, InsertDriveFileOutlined, LabelOutlined, LinkOutlined, MailOutlined, NotificationsOutlined, OpenInNew, RadioButtonUnchecked, Repeat, Star, StarBorder, CheckCircle, WbSunnyOutlined } from "@mui/icons-material";
import { DatePicker } from "@mui/x-date-pickers/DatePicker";
import { DateTimePicker } from "@mui/x-date-pickers/DateTimePicker";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";
import { KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ChecklistItem, PatternedRecurrence, TaskFileAttachment, TodoTask } from "microsoft-graph";
import { useTypeDispatch, useTypeSelector } from "../../../store";
import * as api from "../../../api/tasks";
import { pushAlertStack } from "../../alerts/alertsSlice";
import { downloadAttachment, isOwnPopout, openOwnPopout } from "../../mail/utils";
import { addChecklistItem, deleteChecklistItem, deleteTask, setMyDay, taskAttachmentsChanged, todayKey, updateChecklistItem, updateTask } from "../tasksSlice";
import { dayjs, Dayjs, graphDateToDate } from "../../calendar/dates";
import RecurrenceEditor, { describeRecurrence } from "../../calendar/components/RecurrenceEditor";
import { buildRecurrence, dueDateValue, formatDateOnly, isSavableDate, moveRecurrence, repeatKey, RepeatPreset, taskCompletedDate, taskDueDate } from "../taskDates";
import { taskNotesText } from "../taskNotes";
import { formatFileSize, safeWebUrl } from "../taskFiles";
import { presetColor } from "../../mail/categories";
import ConfirmDialog from "../../../components/common/ConfirmDialog";

type TaskDetailProps = {
  listId: string;
  task: TodoTask;
  onClose: () => void;
  onDeleted: () => void;
};

// Dynamic translation keys, picked up by scripts/extractTranslations.py:
// t("Never")
// t("Daily")
// t("Weekdays")
// t("Weekly")
// t("Monthly")
// t("Yearly")
const REPEAT_OPTIONS: Array<{ key: RepeatPreset; label: string }> = [
  { key: "none", label: "Never" },
  { key: "daily", label: "Daily" },
  { key: "weekdays", label: "Weekdays" },
  { key: "weekly", label: "Weekly" },
  { key: "monthly", label: "Monthly" },
  { key: "yearly", label: "Yearly" },
];

// The pickers report every keystroke and view step. Edits stay in a draft until
// they are accepted, the field is left or Enter is pressed.
function usePickerDraft(value: Dayjs | null, save: (value: Dayjs | null) => void) {
  const stamp = value ? value.valueOf() : null;
  const [draft, setDraft] = useState(value);
  const saved = useRef(stamp);
  useEffect(() => { saved.current = stamp; setDraft(value); }, [stamp]);
  const commit = (next: Dayjs | null) => {
    if (!isSavableDate(next)) { setDraft(value); return; }
    const nextStamp = next ? next.valueOf() : null;
    if (nextStamp === saved.current) return;
    saved.current = nextStamp;
    save(next);
  };
  return {
    value: draft,
    onChange: setDraft,
    onAccept: commit,
    onClear: () => commit(null),
    onBlur: () => commit(draft),
    onKeyDown: (e: KeyboardEvent) => { if (e.key === "Enter") commit(draft); },
  };
}

const TaskDetail = ({ listId, task, onClose, onDeleted }: TaskDetailProps) => {
  const { t, i18n } = useTranslation();
  const dispatch = useTypeDispatch();
  const categories = useTypeSelector(state => state.mail.categories);
  const [title, setTitle] = useState(task.title || "");
  const savedNotes = useMemo(() => taskNotesText(task.body), [task.body?.contentType, task.body?.content]);
  const [notes, setNotes] = useState(savedNotes);
  const [newStep, setNewStep] = useState("");
  const [editingStep, setEditingStepState] = useState<{ id: string; value: string } | null>(null);
  // Mirrors editingStep so a blur after Enter/Escape cannot commit a second time
  const editingStepRef = useRef<{ id: string; value: string } | null>(null);
  const setEditingStep = (value: { id: string; value: string } | null) => { editingStepRef.current = value; setEditingStepState(value); };
  const [repeatAnchor, setRepeatAnchor] = useState<HTMLElement | null>(null);
  const [catAnchor, setCatAnchor] = useState<HTMLElement | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [customRepeat, setCustomRepeat] = useState(false);
  const focused = useRef<"title" | "notes" | null>(null);
  const inMyDay = useTypeSelector(state => state.tasks.myDay[task.id!] === todayKey());
  const [attachments, setAttachments] = useState<TaskFileAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  // Answers for a task that is no longer shown are dropped
  const shownTask = useRef(task.id);
  shownTask.current = task.id;
  const fail = (err: unknown) => dispatch(pushAlertStack({ message: err instanceof Error ? err.message : String(err), severity: "error" }));

  useEffect(() => {
    setAttachments([]);
    if (!task.hasAttachments) return;
    const id = task.id!;
    api.getTaskAttachments(listId, id).then(items => { if (shownTask.current === id) setAttachments(items); }).catch(fail);
  }, [task.id, listId]);

  const addFiles = async (files: File[]) => {
    const id = task.id!;
    setUploading(true);
    for (const file of files) {
      try {
        const added = await api.addTaskAttachment(listId, id, file);
        dispatch(taskAttachmentsChanged({ listId, taskId: id, hasAttachments: true }));
        if (shownTask.current === id) setAttachments(current => [...current, added]);
      } catch (err) {
        fail(err);
      }
    }
    setUploading(false);
  };

  const download = async (attachment: TaskFileAttachment) => {
    try {
      downloadAttachment(await api.getTaskAttachment(listId, task.id!, attachment.id!));
    } catch (err) {
      fail(err);
    }
  };

  const removeAttachment = async (attachment: TaskFileAttachment) => {
    const id = task.id!;
    try {
      await api.deleteTaskAttachment(listId, id, attachment.id!);
      const rest = attachments.filter(a => a.id !== attachment.id);
      if (shownTask.current === id) setAttachments(rest);
      if (!rest.length) dispatch(taskAttachmentsChanged({ listId, taskId: id, hasAttachments: false }));
    } catch (err) {
      fail(err);
    }
  };

  const links = (task.linkedResources || []).filter(link => safeWebUrl(link.webUrl));
  // A message of this app opens signed in, a plain new tab would have to sign in first
  const openLink = (e: React.MouseEvent, url: string) => {
    if (isOwnPopout(url) && openOwnPopout(url)) e.preventDefault();
  };

  useEffect(() => {
    setTitle(task.title || "");
    setNotes(savedNotes);
  }, [task.id]);
  // A late response to an earlier edit must not replace what is being typed
  useEffect(() => { if (focused.current !== "title") setTitle(task.title || ""); }, [task.title]);
  useEffect(() => { if (focused.current !== "notes") setNotes(savedNotes); }, [savedNotes]);

  const patch = (props: Partial<TodoTask>) => dispatch(updateTask({ listId, task: { id: task.id, ...props } }));
  const completed = task.status === "completed";
  const steps = task.checklistItems || [];
  const doneSteps = steps.filter(s => s.isChecked).length;

  const commitTitle = () => { focused.current = null; if (title.trim() && title.trim() !== task.title) patch({ title: title.trim() }); else setTitle(task.title || ""); };
  // HTML bodies are edited as their text; only an actual edit replaces them
  const commitNotes = () => { focused.current = null; if (notes !== savedNotes) patch({ body: { contentType: "text", content: notes } }); };

  const addStep = () => {
    if (!newStep.trim()) return;
    dispatch(addChecklistItem({ listId, taskId: task.id!, displayName: newStep.trim() }));
    setNewStep("");
  };

  const commitStep = () => {
    const edit = editingStepRef.current;
    if (!edit) return;
    setEditingStep(null);
    const item = steps.find(s => s.id === edit.id);
    if (item && edit.value.trim() && edit.value.trim() !== item.displayName) {
      dispatch(updateChecklistItem({ listId, taskId: task.id!, item: { id: item.id, displayName: edit.value.trim() } }));
    }
  };

  const toggleStep = (item: ChecklistItem) => dispatch(updateChecklistItem({ listId, taskId: task.id!, item: { id: item.id, isChecked: !item.isChecked } }));

  const handleDelete = async () => {
    const result = await dispatch(deleteTask({ listId, taskId: task.id! }));
    if (deleteTask.fulfilled.match(result)) onDeleted();
  };

  const dueDate = taskDueDate(task.dueDateTime);
  const due = dueDate ? dayjs(dueDate) : null;
  const reminder = task.reminderDateTime?.dateTime ? dayjs(graphDateToDate(task.reminderDateTime)) : null;
  const created = task.createdDateTime ? new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium" }).format(new Date(task.createdDateTime)) : "";
  const completedAt = formatDateOnly(taskCompletedDate(task.completedDateTime), i18n.language);
  const currentRepeat = repeatKey(task.recurrence);

  const setDue = (date: string | null) => {
    // The series moves with the due date; a repeat needs a due date
    const recurrence = task.recurrence ? { recurrence: date ? moveRecurrence(task.recurrence, date) : null } : {};
    patch({ dueDateTime: dueDateValue(date), ...recurrence });
  };

  const repeatStart = dueDate || dayjs().format("YYYY-MM-DD");
  const setRecurrence = (recurrence: PatternedRecurrence | null) => patch({ recurrence, ...(recurrence && !dueDate ? { dueDateTime: dueDateValue(repeatStart) } : {}) });
  const setRepeat = (key: RepeatPreset) => setRecurrence(buildRecurrence(key, repeatStart));

  const duePicker = usePickerDraft(due, value => setDue(value ? value.format("YYYY-MM-DD") : null));
  const reminderPicker = usePickerDraft(reminder, value => patch({
    reminderDateTime: value ? { dateTime: value.utc().format("YYYY-MM-DDTHH:mm:ss"), timeZone: "UTC" } : null,
    isReminderOn: Boolean(value),
  }));

  // Enter commits by blurring, so the onBlur handler is the only commit path
  const onKey = (cancel?: () => void) => (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); (e.target as HTMLElement).blur(); }
    if (e.key === "Escape") cancel?.();
  };

  return (
    <Box sx={{ display: "flex", flexDirection: "column", height: "100%", overflowY: "auto" }} aria-label={t("Task details")}>
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, px: 2, py: 1 }}>
        <IconButton size="small" onClick={onClose} aria-label={t("Close")} sx={{ display: { md: "none" } }}><ArrowBack /></IconButton>
        <Box sx={{ flex: 1 }} />
        <IconButton size="small" onClick={onClose} aria-label={t("Close")} sx={{ display: { xs: "none", md: "inline-flex" } }}><Close /></IconButton>
      </Box>
      <Box sx={{ px: 2, display: "flex", alignItems: "flex-start", gap: 1 }}>
        <Checkbox icon={<RadioButtonUnchecked />} checkedIcon={<CheckCircle />} checked={completed} onChange={() => patch({ status: completed ? "notStarted" : "completed" })} inputProps={{ "aria-label": t("Mark as completed") }} />
        <InputBase
          fullWidth
          multiline
          value={title}
          onChange={e => setTitle(e.target.value)}
          onFocus={() => { focused.current = "title"; }}
          onBlur={commitTitle}
          onKeyDown={onKey(() => setTitle(task.title || ""))}
          sx={{ fontSize: 18, fontWeight: 600, mt: 0.5, textDecoration: completed ? "line-through" : "none", color: completed ? "text.secondary" : "text.primary" }}
          inputProps={{ "aria-label": t("Title") }}
        />
        <Tooltip title={task.importance === "high" ? t("Remove importance") : t("Mark as important")}>
          <IconButton onClick={() => patch({ importance: task.importance === "high" ? "normal" : "high" })} aria-pressed={task.importance === "high"} aria-label={t("Important")}>
            {task.importance === "high" ? <Star color="primary" /> : <StarBorder />}
          </IconButton>
        </Tooltip>
      </Box>

      <Box sx={{ px: 2, pl: 7, pb: 1 }}>
        {steps.map(item => (
          <Box key={item.id} sx={{ display: "flex", alignItems: "center", gap: 0.5, "&:hover .step-delete, &:focus-within .step-delete": { opacity: 1 } }}>
            <Checkbox size="small" checked={Boolean(item.isChecked)} onChange={() => toggleStep(item)} inputProps={{ "aria-label": item.displayName || "" }} />
            {editingStep?.id === item.id ? (
              <InputBase autoFocus fullWidth value={editingStep?.value || ""} onChange={e => setEditingStep({ id: item.id!, value: e.target.value })} onBlur={commitStep} onKeyDown={onKey(() => setEditingStep(null))} sx={{ fontSize: 14 }} />
            ) : (
              <Typography variant="body2" role="button" tabIndex={0} onClick={() => setEditingStep({ id: item.id!, value: item.displayName || "" })} onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setEditingStep({ id: item.id!, value: item.displayName || "" }); } }} sx={{ flex: 1, cursor: "text", textDecoration: item.isChecked ? "line-through" : "none", color: item.isChecked ? "text.secondary" : "text.primary" }}>
                {item.displayName}
              </Typography>
            )}
            <IconButton className="step-delete" size="small" onClick={() => dispatch(deleteChecklistItem({ listId, taskId: task.id!, itemId: item.id! }))} sx={{ opacity: 0 }} aria-label={t("Delete step")}><Close fontSize="small" /></IconButton>
          </Box>
        ))}
        <Box sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
          <Add fontSize="small" color="primary" sx={{ mx: 1.1 }} />
          <InputBase fullWidth placeholder={steps.length ? t("Next step") : t("Add step")} value={newStep} onChange={e => setNewStep(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); addStep(); } }} onBlur={addStep} sx={{ fontSize: 14 }} inputProps={{ "aria-label": t("Add step") }} />
        </Box>
        {steps.length > 0 && <Typography variant="caption" color="text.secondary">{t("{{done}} of {{total}} steps", { done: doneSteps, total: steps.length })}</Typography>}
      </Box>

      {links.length > 0 && (
        <>
          <Divider />
          <Box sx={{ px: 2, py: 0.5 }}>
            {links.map(link => (
              <Box key={link.id} sx={{ display: "flex", alignItems: "center", gap: 1.5, minHeight: 44 }}>
                {/outlook|mail/i.test(link.applicationName || "") ? <MailOutlined fontSize="small" color="action" /> : <LinkOutlined fontSize="small" color="action" />}
                <Typography variant="body2" noWrap sx={{ flex: 1, minWidth: 0 }}>{link.displayName || link.applicationName || link.webUrl}</Typography>
                <Button size="small" component="a" href={safeWebUrl(link.webUrl)} target="_blank" rel="noopener noreferrer" onClick={(e: React.MouseEvent) => openLink(e, link.webUrl!)} endIcon={<OpenInNew fontSize="small" />} sx={{ flexShrink: 0, textTransform: "none" }}>
                  {link.applicationName ? t("Open in {{app}}", { app: link.applicationName }) : t("Open")}
                </Button>
              </Box>
            ))}
          </Box>
        </>
      )}
      <Divider />
      <LocalizationProvider dateAdapter={AdapterDayjs} adapterLocale={dayjs.locale()}>
        <Box sx={{ px: 2, py: 1, display: "flex", flexDirection: "column", gap: 0.5 }}>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, minHeight: 44 }}>
            <WbSunnyOutlined fontSize="small" color={inMyDay ? "primary" : "action"} />
            <Button size="small" color={inMyDay ? "primary" : "inherit"} aria-pressed={inMyDay} onClick={() => dispatch(setMyDay({ listId, taskId: task.id!, on: !inMyDay }))} sx={{ justifyContent: "flex-start", flex: 1, textTransform: "none", fontWeight: 400 }}>
              {inMyDay ? t("Remove from My Day") : t("Add to My Day")}
            </Button>
          </Box>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, minHeight: 44 }}>
            <CalendarTodayOutlined fontSize="small" color={due ? "primary" : "action"} />
            <DatePicker
              value={duePicker.value}
              onChange={duePicker.onChange}
              onAccept={duePicker.onAccept}
              slotProps={{ textField: { size: "small", variant: "standard", placeholder: t("Add due date"), InputProps: { disableUnderline: true }, sx: { flex: 1 }, onBlur: duePicker.onBlur, onKeyDown: duePicker.onKeyDown }, field: { clearable: true, onClear: duePicker.onClear } }}
            />
          </Box>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, minHeight: 44 }}>
            <NotificationsOutlined fontSize="small" color={reminder ? "primary" : "action"} />
            <DateTimePicker
              value={reminderPicker.value}
              onChange={reminderPicker.onChange}
              onAccept={reminderPicker.onAccept}
              slotProps={{ textField: { size: "small", variant: "standard", placeholder: t("Remind me"), InputProps: { disableUnderline: true }, sx: { flex: 1 }, onBlur: reminderPicker.onBlur, onKeyDown: reminderPicker.onKeyDown }, field: { clearable: true, onClear: reminderPicker.onClear } }}
            />
          </Box>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, minHeight: 44 }}>
            <Repeat fontSize="small" color={task.recurrence ? "primary" : "action"} />
            <Button size="small" color={task.recurrence ? "primary" : "inherit"} onClick={e => setRepeatAnchor(e.currentTarget)} sx={{ justifyContent: "flex-start", flex: 1, textTransform: "none", fontWeight: 400 }}>
              {!task.recurrence ? t("Repeat") : currentRepeat === "custom" ? describeRecurrence(task.recurrence, t) : t(REPEAT_OPTIONS.find(o => o.key === currentRepeat)?.label || "Repeats")}
            </Button>
            <Menu anchorEl={repeatAnchor} open={Boolean(repeatAnchor)} onClose={() => setRepeatAnchor(null)}>
              {REPEAT_OPTIONS.map(o => (
                <MenuItem key={o.key} selected={currentRepeat === o.key} onClick={() => { setRepeatAnchor(null); setRepeat(o.key); }}>
                  {t(o.label)}
                </MenuItem>
              ))}
              <Divider />
              <MenuItem selected={currentRepeat === "custom"} onClick={() => { setRepeatAnchor(null); setCustomRepeat(true); }}>{t("Custom")}</MenuItem>
            </Menu>
            <RecurrenceEditor open={customRepeat} start={dayjs(repeatStart)} value={task.recurrence} onChange={setRecurrence} onClose={() => setCustomRepeat(false)} />
          </Box>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, minHeight: 44, flexWrap: "wrap" }}>
            <LabelOutlined fontSize="small" color={task.categories?.length ? "primary" : "action"} />
            <Button size="small" color="inherit" onClick={e => setCatAnchor(e.currentTarget)} sx={{ textTransform: "none", fontWeight: 400 }}>{t("Pick a category")}</Button>
            {task.categories?.map(c => <Chip key={c} size="small" label={c} onDelete={() => patch({ categories: task.categories!.filter(x => x !== c) })} icon={<Box sx={{ width: 10, height: 10, borderRadius: "50%", bgcolor: presetColor(categories.find(x => x.displayName === c)?.color), ml: 1 }} />} />)}
            <Menu anchorEl={catAnchor} open={Boolean(catAnchor)} onClose={() => setCatAnchor(null)}>
              {categories.length === 0 && <MenuItem disabled>{t("No categories yet")}</MenuItem>}
              {categories.map(c => (
                <MenuItem key={c.id} onClick={() => patch({ categories: task.categories?.includes(c.displayName!) ? task.categories.filter(x => x !== c.displayName) : [...(task.categories || []), c.displayName!] })}>
                  <ListItemIcon><Box sx={{ width: 12, height: 12, borderRadius: "50%", bgcolor: presetColor(c.color) }} /></ListItemIcon>
                  <ListItemText>{c.displayName}</ListItemText>
                  {task.categories?.includes(c.displayName!) && <Check fontSize="small" />}
                </MenuItem>
              ))}
            </Menu>
          </Box>
          <Box sx={{ display: "flex", alignItems: "center", gap: 1.5, minHeight: 44 }}>
            <AttachFile fontSize="small" color={attachments.length ? "primary" : "action"} />
            <Button size="small" color="inherit" disabled={uploading} onClick={() => fileInput.current?.click()} sx={{ justifyContent: "flex-start", flex: 1, textTransform: "none", fontWeight: 400 }}>{t("Add file")}</Button>
            {uploading && <CircularProgress size={16} aria-label={t("Uploading…")} />}
            <input ref={fileInput} type="file" multiple hidden onChange={e => { const files = Array.from(e.target.files || []); e.target.value = ""; if (files.length) addFiles(files); }} />
          </Box>
          {attachments.map(attachment => (
            <Box key={attachment.id || attachment.name} sx={{ display: "flex", alignItems: "center", gap: 1, pl: 4.5 }}>
              <InsertDriveFileOutlined fontSize="small" color="action" />
              <Button size="small" color="inherit" disabled={!attachment.id} onClick={() => download(attachment)} sx={{ flex: 1, minWidth: 0, justifyContent: "flex-start", textTransform: "none", fontWeight: 400 }}>
                <Typography variant="body2" noWrap>{attachment.name}</Typography>
              </Button>
              <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0 }}>{formatFileSize(attachment.size, i18n.language)}</Typography>
              <Tooltip title={t("Remove file")}><span><IconButton size="small" disabled={!attachment.id} onClick={() => removeAttachment(attachment)} aria-label={t("Remove file")}><Close fontSize="small" /></IconButton></span></Tooltip>
            </Box>
          ))}
        </Box>
      </LocalizationProvider>
      <Divider />
      <Box sx={{ px: 2, py: 1.5, flex: 1 }}>
        <TextField
          fullWidth
          multiline
          minRows={4}
          variant="standard"
          placeholder={t("Add note")}
          value={notes}
          onChange={e => setNotes(e.target.value)}
          onFocus={() => { focused.current = "notes"; }}
          onBlur={commitNotes}
          InputProps={{ disableUnderline: true }}
          inputProps={{ "aria-label": t("Notes") }}
        />
      </Box>
      <Divider />
      <Box sx={{ display: "flex", alignItems: "center", px: 2, py: 1 }}>
        <Typography variant="caption" color="text.secondary" sx={{ flex: 1 }}>
          {completed && completedAt ? t("Completed {{date}}", { date: completedAt }) : t("Created {{date}}", { date: created })}
        </Typography>
        <Tooltip title={t("Delete task")}><IconButton size="small" onClick={() => setConfirmDelete(true)} aria-label={t("Delete task")}><DeleteOutline fontSize="small" /></IconButton></Tooltip>
      </Box>
      <ConfirmDialog open={confirmDelete} title={t("Delete task?")} description={t("\"{{title}}\" will be permanently deleted.", { title: task.title })} confirmLabel={t("Delete")} destructive onConfirm={handleDelete} onClose={() => setConfirmDelete(false)} />
    </Box>
  );
};

export default TaskDetail;
