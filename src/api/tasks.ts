// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2020-2024 grommunio GmbH

import { ChecklistItem, LinkedResource, TaskFileAttachment, TodoTask, TodoTaskList } from "microsoft-graph";
import { ApiError, checkLink, del, getAll, getNextPage, getPage, Page, patch, post, put, QueryOptions } from "./graph";
import { fileToBase64 } from "../utils";
import { getFileContent } from "./fileContent";

const tasksBase = (listId: string) => `/me/todo/lists/${listId}/tasks`;

const TASK_EXPAND = "checklistItems,linkedResources";
let stepsOnly = false;

export function resetTaskExpandSupport() {
  stepsOnly = false;
}

// Not every server expands the linked resources along with the steps
async function withExpand<T>(load: (options: QueryOptions) => Promise<T>): Promise<T> {
  if (!stepsOnly) {
    try {
      return await load({ expand: TASK_EXPAND });
    } catch (err) {
      if (!(err instanceof ApiError) || ![400, 501].includes(err.status)) throw err;
    }
  }
  const result = await load({ expand: "checklistItems" });
  stepsOnly = true;
  return result;
}

export async function getUserTaskLists(): Promise<TodoTaskList[]> {
  return getAll<TodoTaskList>('/me/todo/lists', { top: 100 });
}

// Open tasks only; years of completed ones are paged in on demand
export async function getUserTasks(tasklistID: string): Promise<TodoTask[]> {
  return withExpand(options => getAll<TodoTask>(tasksBase(tasklistID), { ...options, top: 200, filter: "status ne 'completed'" }));
}

export async function getCompletedTasks(tasklistID: string, nextLink?: string): Promise<Page<TodoTask>> {
  if (nextLink) return getNextPage<TodoTask>(nextLink);
  return withExpand(options => getPage<TodoTask>(tasksBase(tasklistID), { ...options, top: 100, filter: "status eq 'completed'" }));
}

export async function postTaskList(taskList: TodoTaskList): Promise<TodoTaskList> {
  return post<TodoTaskList>('/me/todo/lists', taskList);
}

export async function patchTaskList(taskListId: string, displayName: string): Promise<TodoTaskList> {
  return patch<TodoTaskList>('/me/todo/lists/' + taskListId, { displayName });
}

export async function deleteTaskList(taskListId: string): Promise<void> {
  return del('/me/todo/lists/' + taskListId);
}

export async function postTask(tasklistID: string, task: TodoTask): Promise<TodoTask> {
  return post<TodoTask>(tasksBase(tasklistID), task);
}

export async function deleteTask(taskId: string, tasklistID: string): Promise<void> {
  return del(tasksBase(tasklistID) + '/' + taskId);
}

export async function patchTask(task: TodoTask, tasklistID: string): Promise<TodoTask> {
  const { id, checklistItems, linkedResources, attachments, extensions, hasAttachments, ...props } = task;
  void [checklistItems, linkedResources, attachments, extensions, hasAttachments];
  return patch<TodoTask>(tasksBase(tasklistID) + '/' + id, props);
}

export async function postChecklistItem(listId: string, taskId: string, displayName: string): Promise<ChecklistItem> {
  return post<ChecklistItem>(`${tasksBase(listId)}/${taskId}/checklistItems`, { displayName });
}

export async function patchChecklistItem(listId: string, taskId: string, item: ChecklistItem): Promise<ChecklistItem> {
  const { id, ...props } = item;
  return patch<ChecklistItem>(`${tasksBase(listId)}/${taskId}/checklistItems/${id}`, props);
}

export async function deleteChecklistItem(listId: string, taskId: string, itemId: string): Promise<void> {
  return del(`${tasksBase(listId)}/${taskId}/checklistItems/${itemId}`);
}

// Over 3 MB needs an upload session (25 MB max)
export const SMALL_TASK_ATTACHMENT = 3 * 1024 * 1024;
export const MAX_TASK_ATTACHMENT = 25 * 1024 * 1024;
const UPLOAD_CHUNK = 4 * 1024 * 1024;
const FILE_ATTACHMENT = "#microsoft.graph.taskFileAttachment";

const attachmentsBase = (listId: string, taskId: string) => `${tasksBase(listId)}/${taskId}/attachments`;

export async function getTaskAttachments(listId: string, taskId: string): Promise<TaskFileAttachment[]> {
  return getAll<TaskFileAttachment>(attachmentsBase(listId, taskId), { select: ["id", "name", "size", "contentType"] });
}

// With contentBytes
export async function getTaskAttachment(listId: string, taskId: string, attachmentId: string): Promise<TaskFileAttachment> {
  return getFileContent<TaskFileAttachment>(`${attachmentsBase(listId, taskId)}/${attachmentId}`, ["id", "name", "size", "contentType"]);
}

async function uploadTaskAttachment(base: string, data: Blob, name: string, contentType: string): Promise<void> {
  const session = await post<{ uploadUrl: string }>(`${base}/createUploadSession`, {
    attachmentInfo: { attachmentType: "file", name, size: data.size, contentType },
  });
  // The session lives on the Graph host and needs the token, unlike the Outlook ones
  const uploadUrl = checkLink(session.uploadUrl);
  try {
    for (let offset = 0; offset < data.size; offset += UPLOAD_CHUNK) {
      const end = Math.min(offset + UPLOAD_CHUNK, data.size);
      await put(uploadUrl, data.slice(offset, end), {
        headers: { "Content-Type": "application/octet-stream", "Content-Range": `bytes ${offset}-${end - 1}/${data.size}` },
      });
    }
  } catch (err) {
    await del(uploadUrl).catch(() => undefined);
    throw err;
  }
}

function base64ToBlob(base64: string, type: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type });
}

export async function addTaskAttachment(listId: string, taskId: string, file: File): Promise<TaskFileAttachment> {
  if (file.size > MAX_TASK_ATTACHMENT) throw new Error("The file is too large");
  const base = attachmentsBase(listId, taskId);
  const contentType = file.type || "application/octet-stream";
  if (file.size <= SMALL_TASK_ATTACHMENT) {
    return post<TaskFileAttachment>(base, {
      "@odata.type": FILE_ATTACHMENT,
      name: file.name,
      contentType,
      contentBytes: (await fileToBase64(file)).split("base64,")[1],
    });
  }
  await uploadTaskAttachment(base, file, file.name, contentType);
  // The last chunk answers without the attachment. A server may count more than the file as its size
  const all = [...await getTaskAttachments(listId, taskId)].reverse();
  return all.find(a => a.name === file.name && a.size === file.size) || all.find(a => a.name === file.name) || { name: file.name, size: file.size, contentType };
}

export async function deleteTaskAttachment(listId: string, taskId: string, attachmentId: string): Promise<void> {
  return del(`${attachmentsBase(listId, taskId)}/${attachmentId}`);
}

// Graph does not expose To Do's own My Day flag, the day a task was added is kept in an open extension
export const MY_DAY_EXTENSION = "com.grommunio.next.myDay";
type MyDayExtension = { id?: string; extensionName?: string; date?: string | null };

const isMyDayExtension = (extension: MyDayExtension) => extension.extensionName === MY_DAY_EXTENSION || Boolean(extension.id?.endsWith(MY_DAY_EXTENSION));

// Open tasks of a list with the day they were added to My Day
export async function getMyDayDates(listId: string): Promise<Record<string, string | null>> {
  const tasks = await getAll<TodoTask>(tasksBase(listId), {
    select: ["id"],
    expand: `extensions($filter=id eq '${MY_DAY_EXTENSION}')`,
    filter: "status ne 'completed'",
    top: 200,
    background: true,
  });
  const dates: Record<string, string | null> = {};
  tasks.forEach(task => {
    if (task.id) dates[task.id] = ((task.extensions || []) as MyDayExtension[]).find(isMyDayExtension)?.date || null;
  });
  return dates;
}

export async function setMyDayDate(listId: string, taskId: string, date: string | null): Promise<void> {
  const base = `${tasksBase(listId)}/${taskId}/extensions`;
  try {
    await patch(`${base}/${MY_DAY_EXTENSION}`, { date });
  } catch (err) {
    if (!(err instanceof ApiError) || err.status !== 404) throw err;
    if (date) await post(base, { "@odata.type": "microsoft.graph.openTypeExtension", extensionName: MY_DAY_EXTENSION, date });
  }
}

// What a copy of a task takes along. The server sets ids and timestamps itself.
export function taskCopyProps(task: TodoTask): TodoTask {
  const copy: TodoTask = { title: task.title, importance: task.importance, status: task.status };
  if (task.body?.content) copy.body = { contentType: task.body.contentType, content: task.body.content };
  if (task.categories?.length) copy.categories = task.categories;
  if (task.dueDateTime) copy.dueDateTime = task.dueDateTime;
  if (task.startDateTime) copy.startDateTime = task.startDateTime;
  if (task.recurrence) copy.recurrence = task.recurrence;
  if (task.isReminderOn && task.reminderDateTime) {
    copy.reminderDateTime = task.reminderDateTime;
    copy.isReminderOn = true;
  }
  return copy;
}

// Graph has no move for tasks: the task is copied to the other list and the original deleted afterwards
export async function moveTask(task: TodoTask, fromListId: string, toListId: string): Promise<TodoTask> {
  const created = await postTask(toListId, taskCopyProps(task));
  const target = `${tasksBase(toListId)}/${created.id}`;
  const checklistItems: ChecklistItem[] = [];
  const linkedResources: LinkedResource[] = [];
  let hasAttachments = false;
  try {
    for (const item of task.checklistItems || []) {
      checklistItems.push(await post<ChecklistItem>(`${target}/checklistItems`, { displayName: item.displayName, isChecked: Boolean(item.isChecked) }));
    }
    for (const { applicationName, displayName, externalId, webUrl } of task.linkedResources || []) {
      linkedResources.push(await post<LinkedResource>(`${target}/linkedResources`, { applicationName, displayName, externalId, webUrl }));
    }
    if (task.hasAttachments) {
      for (const { id } of await getTaskAttachments(fromListId, task.id!)) {
        const { name, contentType, contentBytes } = await getTaskAttachment(fromListId, task.id!, id!);
        const type = contentType || "application/octet-stream";
        const data = base64ToBlob(contentBytes || "", type);
        if (data.size > SMALL_TASK_ATTACHMENT) await uploadTaskAttachment(`${target}/attachments`, data, name || "", type);
        else await post(`${target}/attachments`, { "@odata.type": FILE_ATTACHMENT, name, contentType, contentBytes });
        hasAttachments = true;
      }
    }
    await deleteTask(task.id!, fromListId);
  } catch (err) {
    // The original is still complete, drop the partial copy
    await deleteTask(created.id!, toListId).catch(() => undefined);
    throw err;
  }
  return { ...created, checklistItems, linkedResources, hasAttachments };
}
