import "server-only";
import { withoutBlockers } from "@/lib/attention-state";
import { createClient } from "@/lib/database/server";
import type { CatchUp, MyWork, ProjectWork, WorkFilter, WorkItem, WorkItemDetails } from "@/lib/work";

async function call<T>(name: string, args: Record<string, unknown> = {}) {
  const supabase = await createClient();
  // The database checks who may read each one.
  const { data, error } = await supabase.rpc(name as never, args as never);
  if (error) throw new Error(`Could not load ${name.replaceAll("_", " ")}`, { cause: error });
  return data as unknown as T;
}

export const getMyWork = () => call<MyWork>("my_work");
export const getWorkProjects = () => call<{ id: string; name: string; default_due_on: string }[]>("my_work_projects");
export const getAssignable = (projectId: string) => call<{ id: string; name: string }[]>("assignable_people", { p_project_id: projectId });
export const getWorkItem = (id: string) => call<WorkItemDetails | null>("work_item", { p_item_id: id });
export const getProjectWork = (projectId: string) => call<ProjectWork>("project_work", { p_project_id: projectId });
export const getWorkHistory = (projectId: string, { person, state, from, to }: WorkFilter) =>
  call<(WorkItem & { events: number })[]>("work_history", { p_project_id: projectId, p_person: person, p_state: state, p_from: from, p_to: to });
export const getWorkPeople = (projectId: string) => call<{ id: string; name: string }[]>("work_people", { p_project_id: projectId });
/** Days in the viewer's own time zone. Without them, since they last caught up. */
export async function getCatchUp(from?: string, to?: string) {
  const data = await call<CatchUp>("catch_up", { p_from: from, p_to: to });
  const days = data.days.map((day) => ({ ...day, entries: withoutBlockers(day.entries) }));
  return { ...data, days: days.filter(({ entries }) => entries.length > 0) };
}

/** Everyone each project's people can ask, for the new-item form. Few projects, so one call each. */
export async function getAskable() {
  const projects = await getWorkProjects();
  const people = await Promise.all(projects.map((project) => getAssignable(project.id)));
  return projects.map((project, index) => ({ ...project, people: people[index] }));
}
