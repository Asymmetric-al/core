"use client";

import { isWorkerRecordNotSetUpError } from "@asym/database/worker-record-state";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { toast } from "sonner";

import { useAskAgainWhile } from "./use-ask-again-while";
import { useAuth } from "./use-auth";
import { calendarStart, useCalendarNow } from "./use-calendar-now";
import {
  fetchDecodedJsonResult,
  fetchJsonResult,
  isJsonObject,
} from "../http/fetch-result";
import type { FetchJsonValue, FetchJsonObject } from "../http/fetch-result";

// Local type definitions (should match missionary app types)
export type TaskStatus =
  | "not_started"
  | "in_progress"
  | "waiting"
  | "completed"
  | "deferred";

export type TaskPriority = "none" | "low" | "medium" | "high";

export type TaskType =
  | "call"
  | "email"
  | "to_do"
  | "follow_up"
  | "thank_you"
  | "meeting";

export interface Task {
  id: string;
  title: string;
  description?: string | null;
  notes?: string | null;
  task_type: TaskType;
  status: TaskStatus;
  priority: TaskPriority;
  due_date?: string | null;
  reminder_date?: string | null;
  donor_id?: string | null;
  donor?: {
    id: string;
    name: string;
    email?: string | null;
    avatar_url?: string | null;
  } | null;
  sort_key: number;
  is_auto_generated: boolean;
  created_at: string;
  updated_at: string;
  completed_at?: string | null;
}

function optionalText(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === "string";
}

function isTaskDonor(
  value: FetchJsonValue | undefined,
): value is (NonNullable<Task["donor"]> & FetchJsonObject) | null | undefined {
  return (
    value === undefined ||
    value === null ||
    (isJsonObject(value) &&
      typeof value.id === "string" &&
      typeof value.name === "string" &&
      optionalText(value.email) &&
      optionalText(value.avatar_url))
  );
}

function isTask(
  value: FetchJsonValue | undefined,
): value is Task & FetchJsonObject {
  return (
    isJsonObject(value) &&
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    optionalText(value.description) &&
    optionalText(value.notes) &&
    (value.task_type === "call" ||
      value.task_type === "email" ||
      value.task_type === "to_do" ||
      value.task_type === "follow_up" ||
      value.task_type === "thank_you" ||
      value.task_type === "meeting") &&
    (value.status === "not_started" ||
      value.status === "in_progress" ||
      value.status === "waiting" ||
      value.status === "completed" ||
      value.status === "deferred") &&
    (value.priority === "none" ||
      value.priority === "low" ||
      value.priority === "medium" ||
      value.priority === "high") &&
    optionalText(value.due_date) &&
    optionalText(value.reminder_date) &&
    optionalText(value.donor_id) &&
    isTaskDonor(value.donor) &&
    typeof value.sort_key === "number" &&
    typeof value.is_auto_generated === "boolean" &&
    typeof value.created_at === "string" &&
    typeof value.updated_at === "string" &&
    optionalText(value.completed_at)
  );
}

function decodeTaskList(body: FetchJsonValue): Task[] {
  if (
    !isJsonObject(body) ||
    !Array.isArray(body.tasks) ||
    !body.tasks.every(isTask)
  ) {
    throw new TypeError("Expected a task list");
  }

  return body.tasks;
}

function readCreatedTask(body: FetchJsonValue): Task {
  if (!isJsonObject(body) || !isTask(body.task)) {
    throw new TypeError("Expected a created task");
  }

  return body.task;
}

export interface TaskFormData {
  title: string;
  description?: string;
  notes?: string;
  task_type: TaskType;
  status: TaskStatus;
  priority: TaskPriority;
  due_date?: Date | null;
  reminder_date?: Date | null;
  donor_id?: string | null;
}

export interface TaskFilters {
  status?: TaskStatus | "all";
  priority?: TaskPriority | "all";
  task_type?: TaskType | "all";
  donor_id?: string | null;
  search?: string;
  due_date_range?: {
    start?: Date;
    end?: Date;
  };
}

interface UseTasksOptions {
  donorId?: string | null;
  autoFetch?: boolean;
  askAgain?: boolean;
}

interface UseTasksReturn {
  tasks: Task[];
  loading: boolean;
  error: string | null;
  notSetUp: boolean;
  markNotSetUp: () => void;
  filters: TaskFilters;
  setFilters: (filters: TaskFilters) => void;
  filteredTasks: Task[];
  stats: {
    total: number;
    notStarted: number;
    inProgress: number;
    completed: number;
    overdue: number;
    dueToday: number;
    highPriority: number;
  };
  createTask: (data: TaskFormData) => Promise<Task | null>;
  updateTask: (
    id: string,
    data: Partial<TaskFormData | { sort_key: number }>,
  ) => Promise<boolean>;
  moveTask: (
    taskId: string,
    newStatus: TaskStatus,
    newIndex: number,
  ) => Promise<boolean>;
  deleteTask: (id: string) => Promise<boolean | "not_set_up">;
  completeTask: (id: string) => Promise<boolean>;
  reopenTask: (id: string) => Promise<boolean>;
  refresh: () => Promise<void>;
}

interface TaskPatchPayload {
  title?: string;
  description?: string | null;
  task_type?: TaskType;
  status?: TaskStatus;
  priority?: TaskPriority;
  due_date?: string | null;
  donor_id?: string | null;
  sort_key?: number;
}

function taskPayloadFromFormData(
  data: Partial<TaskFormData | { sort_key: number }>,
): TaskPatchPayload {
  const payload: TaskPatchPayload = {};

  if ("title" in data) {
    payload.title = data.title;
  }

  if ("description" in data) {
    payload.description = data.description || null;
  }

  if ("task_type" in data) {
    payload.task_type = data.task_type;
  }

  if ("status" in data) {
    payload.status = data.status;
  }

  if ("priority" in data) {
    payload.priority = data.priority;
  }

  if ("due_date" in data) {
    payload.due_date =
      data.due_date instanceof Date
        ? data.due_date.toISOString()
        : (data.due_date ?? null);
  }

  if ("donor_id" in data) {
    payload.donor_id = data.donor_id || null;
  }

  if ("sort_key" in data) {
    payload.sort_key = data.sort_key;
  }

  return payload;
}

export function useTasks(options: UseTasksOptions = {}): UseTasksReturn {
  const { donorId, autoFetch = true, askAgain = true } = options;
  const { profile } = useAuth();
  const mountedRef = useRef(true);
  const initialFetchDone = useRef(false);
  const requestSequence = useRef(0);

  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notSetUp, setNotSetUp] = useState(false);

  const refuse = useCallback(() => {
    requestSequence.current += 1;
    setLoading(false);
    setNotSetUp(true);
  }, []);

  const markNotSetUp = refuse;

  const [filters, setFilters] = useState<TaskFilters>({
    status: "all",
    priority: "all",
    task_type: "all",
    donor_id: donorId || null,
    search: "",
  });

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const readTasks = useCallback(async () => {
    const requestId = ++requestSequence.current;

    if (!profile?.id) {
      setLoading(false);

      return;
    }

    setLoading(true);
    setError(null);

    const params = new URLSearchParams();

    if (donorId) {
      params.set("donorId", donorId);
    }

    const result = await fetchDecodedJsonResult(
      `/api/missionary/tasks?${params}`,
      decodeTaskList,
      {
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
        },
        method: "GET",
      },
    );

    if (!mountedRef.current || requestId !== requestSequence.current) {
      return;
    }

    if (result.ok) {
      setNotSetUp(false);
      setTasks(result.data);
      initialFetchDone.current = true;
    } else {
      setError(result.error.message);
      const refused = isWorkerRecordNotSetUpError(result.error);
      setNotSetUp((earlier) => earlier || refused);
      console.error("Tasks fetch error:", result.error);
    }

    setLoading(false);
  }, [profile?.id, donorId]);

  const fetchTasks = useCallback(() => readTasks(), [readTasks]);

  useEffect(() => {
    if (autoFetch && profile?.id && !initialFetchDone.current) {
      fetchTasks().catch(() => undefined);
    } else if (!profile?.id && !initialFetchDone.current) {
      setLoading(false);
    }
  }, [fetchTasks, autoFetch, profile?.id]);

  useAskAgainWhile(notSetUp && askAgain, readTasks);

  const filteredTasks = useMemo(
    () =>
      tasks.filter((task) => {
        if (
          filters.status &&
          filters.status !== "all" &&
          task.status !== filters.status
        ) {
          return false;
        }

        if (
          filters.priority &&
          filters.priority !== "all" &&
          task.priority !== filters.priority
        ) {
          return false;
        }

        if (
          filters.task_type &&
          filters.task_type !== "all" &&
          task.task_type !== filters.task_type
        ) {
          return false;
        }

        if (filters.donor_id && task.donor_id !== filters.donor_id) {
          return false;
        }

        if (filters.search) {
          const searchLower = filters.search.toLowerCase();
          const matchesTitle = task.title.toLowerCase().includes(searchLower);

          const matchesDescription = task.description
            ?.toLowerCase()
            .includes(searchLower);

          const matchesDonor = task.donor?.name
            .toLowerCase()
            .includes(searchLower);

          if (!matchesTitle && !matchesDescription && !matchesDonor) {
            return false;
          }
        }

        if (filters.due_date_range && task.due_date) {
          const dueDate = new Date(task.due_date);

          if (
            filters.due_date_range.start &&
            dueDate < filters.due_date_range.start
          ) {
            return false;
          }

          if (
            filters.due_date_range.end &&
            dueDate > filters.due_date_range.end
          ) {
            return false;
          }
        }

        return true;
      }),
    [tasks, filters],
  );

  const currentDay = useCalendarNow("day");
  const [calendar, setCalendar] = useState(() => ({ tasks, now: new Date() }));

  if (calendar.tasks !== tasks && currentDay !== null) {
    setCalendar({ tasks, now: calendarStart(currentDay) });
  }

  const { now } = calendar;

  const stats = useMemo(() => {
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);

    return {
      total: tasks.length,
      notStarted: tasks.filter((t) => t.status === "not_started").length,
      inProgress: tasks.filter(
        (t) => t.status === "in_progress" || t.status === "waiting",
      ).length,
      completed: tasks.filter((t) => t.status === "completed").length,
      overdue: tasks.filter((t) => {
        if (t.status === "completed" || t.status === "deferred") {
          return false;
        }

        if (!t.due_date) {
          return false;
        }

        return new Date(t.due_date) < today;
      }).length,
      dueToday: tasks.filter((t) => {
        if (t.status === "completed" || t.status === "deferred") {
          return false;
        }

        if (!t.due_date) {
          return false;
        }

        const dueDate = new Date(t.due_date);

        return dueDate >= today && dueDate < tomorrow;
      }).length,
      highPriority: tasks.filter(
        (t) => t.priority === "high" && t.status !== "completed",
      ).length,
    };
  }, [tasks, now]);

  const createTask = useCallback(
    async (data: TaskFormData): Promise<Task | null> => {
      if (!profile?.id) {
        toast.error("Not authenticated");

        return null;
      }

      const maxSortKey =
        tasks.length > 0
          ? Math.max(...tasks.map((t) => t.sort_key))
          : Date.now() / 1000;

      const insertData = {
        ...taskPayloadFromFormData(data),
        sort_key: maxSortKey + 100,
      };

      const result = await fetchDecodedJsonResult(
        "/api/missionary/tasks",
        readCreatedTask,
        {
          body: JSON.stringify(insertData),
          credentials: "same-origin",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
          },
          method: "POST",
        },
      );

      if (!result.ok) {
        console.error("Task create error:", result.error);

        if (isWorkerRecordNotSetUpError(result.error)) {
          refuse();
        } else {
          toast.error(result.error.message);
        }

        return null;
      }

      if (mountedRef.current) {
        setTasks((prev) =>
          [...prev, result.data].sort((a, b) => a.sort_key - b.sort_key),
        );
      }

      toast.success("Task created successfully");

      return result.data;
    },
    [profile?.id, refuse, tasks],
  );

  const updateTask = useCallback(
    async (
      id: string,
      data: Partial<TaskFormData | { sort_key: number }>,
    ): Promise<boolean> => {
      const result = await fetchJsonResult(`/api/missionary/tasks/${id}`, {
        body: JSON.stringify(taskPayloadFromFormData(data)),
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        method: "PATCH",
      });

      if (!result.ok) {
        console.error("Task update error:", result.error);

        if (isWorkerRecordNotSetUpError(result.error)) {
          refuse();
        } else {
          toast.error(result.error.message);
        }

        return false;
      }

      await fetchTasks();

      return true;
    },
    [fetchTasks, refuse],
  );

  const moveTask = useCallback(
    async (
      taskId: string,
      newStatus: TaskStatus,
      newIndex: number,
    ): Promise<boolean> => {
      const oldTasks = [...tasks];
      const taskToMove = tasks.find((t) => t.id === taskId);

      if (!taskToMove) {
        return false;
      }

      // Optimistic UI update
      const columnTasks = tasks
        .filter((t) => t.status === newStatus && t.id !== taskId)
        .sort((a, b) => a.sort_key - b.sort_key);

      let newSortKey: number;

      if (columnTasks.length === 0) {
        newSortKey = Date.now() / 1000;
      } else if (newIndex === 0) {
        const firstTask = columnTasks[0];
        newSortKey = firstTask ? firstTask.sort_key - 100 : Date.now() / 1000;
      } else if (newIndex >= columnTasks.length) {
        const lastTask = columnTasks.at(-1);
        newSortKey = lastTask ? lastTask.sort_key + 100 : Date.now() / 1000;
      } else {
        const prevTask = columnTasks[newIndex - 1];
        const nextTask = columnTasks[newIndex];
        newSortKey =
          prevTask && nextTask
            ? (prevTask.sort_key + nextTask.sort_key) / 2
            : Date.now() / 1000;
      }

      const newTasks = tasks
        .map((t) =>
          t.id === taskId
            ? { ...t, status: newStatus, sort_key: newSortKey }
            : t,
        )
        .sort((a, b) => a.sort_key - b.sort_key);

      setTasks(newTasks);

      const result = await fetchJsonResult(`/api/missionary/tasks/${taskId}`, {
        body: JSON.stringify({
          status: newStatus,
          sort_key: newSortKey,
        }),
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        method: "PATCH",
      });

      if (!result.ok) {
        setTasks(oldTasks);
        console.error("Move task error:", result.error);

        if (isWorkerRecordNotSetUpError(result.error)) {
          refuse();
        }

        return false;
      }

      return true;
    },
    [refuse, tasks],
  );

  const deleteTask = useCallback(
    async (id: string): Promise<boolean | "not_set_up"> => {
      const result = await fetchJsonResult(`/api/missionary/tasks/${id}`, {
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
        },
        method: "DELETE",
      });

      if (!result.ok) {
        console.error("Task delete error:", result.error);

        if (isWorkerRecordNotSetUpError(result.error)) {
          refuse();

          return "not_set_up";
        }

        toast.error(result.error.message);

        return false;
      }

      if (mountedRef.current) {
        setTasks((prev) => prev.filter((t) => t.id !== id));
      }

      toast.success("Task deleted");

      return true;
    },
    [refuse],
  );

  const completeTask = useCallback(
    async (id: string): Promise<boolean> => {
      const result = await fetchJsonResult(`/api/missionary/tasks/${id}`, {
        body: JSON.stringify({ status: "completed" }),
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        method: "PATCH",
      });

      if (!result.ok) {
        console.error("Task complete error:", result.error);

        if (isWorkerRecordNotSetUpError(result.error)) {
          refuse();
        } else {
          toast.error(result.error.message);
        }

        return false;
      }

      if (mountedRef.current) {
        setTasks((prev) =>
          prev.map((t) =>
            t.id === id
              ? {
                  ...t,
                  status: "completed",
                  completed_at: new Date().toISOString(),
                }
              : t,
          ),
        );
      }

      toast.success("Task completed");

      return true;
    },
    [refuse],
  );

  const reopenTask = useCallback(
    async (id: string): Promise<boolean> => {
      const result = await fetchJsonResult(`/api/missionary/tasks/${id}`, {
        body: JSON.stringify({ status: "not_started" }),
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        method: "PATCH",
      });

      if (!result.ok) {
        console.error("Task reopen error:", result.error);

        if (isWorkerRecordNotSetUpError(result.error)) {
          refuse();
        } else {
          toast.error(result.error.message);
        }

        return false;
      }

      if (mountedRef.current) {
        setTasks((prev) =>
          prev.map((t) =>
            t.id === id
              ? {
                  ...t,
                  status: "not_started",
                  completed_at: null,
                }
              : t,
          ),
        );
      }

      toast.success("Task reopened");

      return true;
    },
    [refuse],
  );

  return {
    tasks,
    loading,
    error,
    notSetUp,
    markNotSetUp,
    filters,
    setFilters,
    filteredTasks,
    stats,
    createTask,
    updateTask,
    moveTask,
    deleteTask,
    completeTask,
    reopenTask,
    refresh: fetchTasks,
  };
}
