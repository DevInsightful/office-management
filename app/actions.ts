"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  clearSession,
  createSession,
  hashPassword,
  requireAdmin,
  requireUser,
  verifyPassword,
} from "@/lib/auth";
import { getAttendanceDecision, getOfficeTodayIsoDate, getNonWorkingDayStatus, OFFICE_TIME_ZONE } from "@/lib/attendance-policy";
import { getAttendanceHoliday } from "@/lib/attendance-holidays";
import { ensureDb, sql } from "@/lib/db";
import { seedIfEmpty } from "@/lib/seed";
import { SUPPORTED_CURRENCIES } from "@/lib/currency";
import { getFinanceExchangeRates, setCurrencySetting, setFinanceExchangeRates } from "@/lib/settings";
import { getSupabaseBucket, getSupabaseClient } from "@/lib/supabase";
import { findCsvColumnIndex } from "@/lib/csv";
import { parseTabularFile } from "@/lib/spreadsheet";
import { assertFacebookIdAccess } from "@/lib/facebook-ids";
import { validateFacebookIdRow } from "@/lib/facebook-id-validation";
import { SOFA_CATEGORIES } from "@/lib/sofa-categories";

function cleanText(value: FormDataEntryValue | null) {
  return String(value ?? "").trim();
}

function cleanNumber(value: FormDataEntryValue | null) {
  return Number(String(value ?? "0").trim());
}

const MAX_ORDER_IMAGE_UPLOAD_BYTES = 750 * 1024;

export async function createSofaProductAction(formData: FormData) {
  await requireAdmin();
  const productName = cleanText(formData.get("productName"));
  const prices = SOFA_CATEGORIES.map((_, index) => cleanText(formData.get(`price_${index}`)));
  const dimensions = SOFA_CATEGORIES.map((_, index) => cleanText(formData.get(`dimensions_${index}`)));

  if (!productName || productName.length > 120 || prices.some((price) => price !== "" && (!Number.isFinite(Number(price)) || Number(price) < 0)) || dimensions.some((value) => value.length > 100)) {
    redirect("/dashboard/pricing?error=invalid");
  }

  await ensureDb();
  const existing = await sql<{ id: number }[]>`select id from sofa_products where lower(product_name) = lower(${productName}) limit 1`;
  if (existing.length > 0) redirect("/dashboard/pricing?error=duplicate");

  const inserted = await sql<{ id: number }[]>`insert into sofa_products (product_name) values (${productName}) returning id`;
  const productId = inserted[0]?.id;
  if (!productId) redirect("/dashboard/pricing?error=invalid");
  for (const [index, category] of SOFA_CATEGORIES.entries()) {
    const price = prices[index] ? Number(prices[index]) : null;
    await sql`insert into sofa_product_prices (product_id, category, last_price, dimensions) values (${productId}, ${category}, ${price}, ${dimensions[index]}) on conflict (product_id, category) do update set last_price = excluded.last_price, dimensions = excluded.dimensions, updated_at = now()`;
  }
  revalidatePath("/dashboard/pricing");
  redirect("/dashboard/pricing?success=created");
}

export async function updateSofaProductAction(formData: FormData) {
  await requireAdmin();
  const productId = Number(cleanText(formData.get("productId")));
  const productName = cleanText(formData.get("productName"));
  const prices = SOFA_CATEGORIES.map((_, index) => cleanText(formData.get(`price_${index}`)));
  const dimensions = SOFA_CATEGORIES.map((_, index) => cleanText(formData.get(`dimensions_${index}`)));

  if (!Number.isInteger(productId) || productId < 1 || !productName || productName.length > 120 || prices.some((price) => price !== "" && (!Number.isFinite(Number(price)) || Number(price) < 0)) || dimensions.some((value) => value.length > 100)) {
    redirect("/dashboard/pricing?error=invalid");
  }

  await ensureDb();
  const existing = await sql<{ id: number }[]>`select id from sofa_products where lower(product_name) = lower(${productName}) and id <> ${productId} limit 1`;
  if (existing.length > 0) redirect(`/dashboard/pricing?modal=edit&id=${productId}&error=duplicate`);

  await sql`update sofa_products set product_name = ${productName}, updated_at = now() where id = ${productId}`;
  for (const [index, category] of SOFA_CATEGORIES.entries()) {
    const price = prices[index] ? Number(prices[index]) : null;
    await sql`insert into sofa_product_prices (product_id, category, last_price, dimensions) values (${productId}, ${category}, ${price}, ${dimensions[index]}) on conflict (product_id, category) do update set last_price = excluded.last_price, dimensions = excluded.dimensions, updated_at = now()`;
  }
  revalidatePath("/dashboard/pricing");
  redirect("/dashboard/pricing?success=updated");
}

export async function deleteSofaProductAction(formData: FormData) {
  await requireAdmin();
  const productId = Number(cleanText(formData.get("productId")));
  if (!Number.isInteger(productId) || productId < 1) redirect("/dashboard/pricing?error=invalid");

  await ensureDb();
  await sql`delete from sofa_products where id = ${productId}`;
  revalidatePath("/dashboard/pricing");
  redirect("/dashboard/pricing?success=deleted");
}

function cleanDate(value: FormDataEntryValue | null) {
  const parsed = cleanText(value);
  return parsed || getOfficeTodayIsoDate(new Date());
}

export async function updateCurrencyAction(formData: FormData) {
  await requireAdmin();

  const currencyCode = cleanText(formData.get("currency"));

  if (!(SUPPORTED_CURRENCIES as readonly string[]).includes(currencyCode)) {
    redirect("/dashboard/settings?error=invalid_currency");
  }

  await setCurrencySetting(currencyCode);

  revalidatePath("/dashboard", "layout");
  redirect("/dashboard/settings?success=currency_updated");
}

export async function updateFinanceExchangeRatesAction(formData: FormData) {
  await requireAdmin();

  const gbpToPkr = cleanNumber(formData.get("gbpToPkr"));
  const usdToPkr = cleanNumber(formData.get("usdToPkr"));
  if (!Number.isFinite(gbpToPkr) || gbpToPkr <= 0 || !Number.isFinite(usdToPkr) || usdToPkr <= 0) {
    redirect("/dashboard/finance?error=invalid_exchange_rates");
  }

  await setFinanceExchangeRates({ GBP: gbpToPkr, USD: usdToPkr });
  revalidatePath("/dashboard");
  revalidatePath("/dashboard/finance");
  redirect("/dashboard/finance?success=exchange_rates_updated");
}

export async function updateOwnProfileAction(formData: FormData) {
  const actor = await requireUser();

  const personalEmail = cleanText(formData.get("personalEmail")).toLowerCase();
  const bankAccountNo = cleanText(formData.get("bankAccountNo"));
  const bankIban = cleanText(formData.get("bankIban")).toUpperCase();
  const bankName = cleanText(formData.get("bankName"));
  const accountTitle = cleanText(formData.get("accountTitle"));

  const normalizedPersonalEmail = personalEmail || null;
  const normalizedBankAccountNo = bankAccountNo || null;
  const normalizedBankIban = bankIban || null;
  const normalizedBankName = bankName || null;
  const normalizedAccountTitle = accountTitle || null;

  await sql`
    update users
    set
      personal_email = ${normalizedPersonalEmail},
      bank_account_no = ${normalizedBankAccountNo},
      bank_iban = ${normalizedBankIban},
      bank_name = ${normalizedBankName},
      account_title = ${normalizedAccountTitle},
      profile_details_updated_at = now()
    where id = ${actor.id}
  `;

  revalidatePath("/dashboard", "layout");
  revalidatePath("/dashboard/profile");
  redirect("/dashboard/profile?success=profile_updated");
}

function cleanBoolean(value: FormDataEntryValue | null) {
  return value === "on" || value === "true";
}

export async function loginAction(formData: FormData) {
  await ensureDb();
  await seedIfEmpty();

  const email = cleanText(formData.get("email")).toLowerCase();
  const password = cleanText(formData.get("password"));

  if (!email || !password) {
    redirect("/?error=missing_credentials");
  }

  const users = await sql<
    {
      id: number;
      password_hash: string;
      active: boolean;
    }[]
  >`
    select id, password_hash, active
    from users
    where lower(email) = ${email}
    limit 1
  `;

  const user = users[0];

  if (!user?.active) {
    redirect("/?error=invalid_credentials");
  }

  const valid = await verifyPassword(password, user.password_hash);

  if (!valid) {
    redirect("/?error=invalid_credentials");
  }

  await createSession(user.id);
  redirect("/dashboard");
}

export async function logoutAction() {
  await clearSession();
  redirect("/");
}

export async function createUserAction(formData: FormData) {
  const actor = await requireAdmin();

  const role = cleanText(formData.get("role"));
  const fullName = cleanText(formData.get("fullName"));
  const email = cleanText(formData.get("email")).toLowerCase();
  const password = cleanText(formData.get("password"));
  const joinedOn = cleanDate(formData.get("joinedOn"));
  const salary = cleanNumber(formData.get("salary"));

  if (!fullName || !email || !password) {
    redirect("/?error=missing_user_fields");
  }

  if (role === "admin" && actor.role !== "super_admin") {
    redirect("/?error=forbidden");
  }

  if (!["admin", "employee"].includes(role)) {
    redirect("/?error=invalid_role");
  }

  const passwordHash = await hashPassword(password);

  await sql`
    insert into users (full_name, email, password_hash, role, joined_on, salary, created_by)
    values (${fullName}, ${email}, ${passwordHash}, ${role}, ${joinedOn}, ${salary}, ${actor.id})
    on conflict (email) do nothing
  `;

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/employees");
  redirect("/dashboard/employees");
}

export async function updateUserAction(formData: FormData) {
  const actor = await requireAdmin();

  const userId = cleanNumber(formData.get("userId"));
  const role = cleanText(formData.get("role"));
  const fullName = cleanText(formData.get("fullName"));
  const email = cleanText(formData.get("email")).toLowerCase();
  const password = cleanText(formData.get("password"));
  const joinedOn = cleanDate(formData.get("joinedOn"));
  const salary = cleanNumber(formData.get("salary"));
  const canManagePages = cleanBoolean(formData.get("canManagePages"));

  if (!userId || !fullName || !email || !["admin", "employee"].includes(role)) {
    redirect("/dashboard/employees?error=invalid_user_fields");
  }

  const users = await sql<{ id: number; role: "super_admin" | "admin" | "employee" }[]>`
    select id, role
    from users
    where id = ${userId}
    limit 1
  `;

  const target = users[0];

  if (!target || target.role === "super_admin") {
    redirect("/dashboard/employees?error=invalid_user_target");
  }

  if (actor.role !== "super_admin" && (role !== "employee" || target.role !== "employee")) {
    redirect("/dashboard/employees?error=forbidden");
  }

  if (role === "admin" && actor.role !== "super_admin") {
    redirect("/dashboard/employees?error=forbidden");
  }

  if (password) {
    const passwordHash = await hashPassword(password);

    await sql`
      update users
      set
        role = ${role},
        full_name = ${fullName},
        email = ${email},
        password_hash = ${passwordHash},
        joined_on = ${joinedOn},
        salary = ${salary},
        can_manage_pages = ${canManagePages}
      where id = ${userId}
    `;
  } else {
    await sql`
      update users
      set
        role = ${role},
        full_name = ${fullName},
        email = ${email},
        joined_on = ${joinedOn},
        salary = ${salary},
        can_manage_pages = ${canManagePages}
      where id = ${userId}
    `;
  }

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/employees");
  revalidatePath("/dashboard/facebook-ids");
  redirect("/dashboard/employees");
}

export async function deleteUserAction(formData: FormData) {
  const actor = await requireAdmin();
  const userId = cleanNumber(formData.get("userId"));

  if (!userId || userId === actor.id) {
    redirect("/dashboard/employees?error=invalid_delete_target");
  }

  const users = await sql<{ id: number; role: "super_admin" | "admin" | "employee" }[]>`
    select id, role
    from users
    where id = ${userId}
    limit 1
  `;

  const target = users[0];

  if (!target || target.role === "super_admin") {
    redirect("/dashboard/employees?error=invalid_delete_target");
  }

  if (actor.role !== "super_admin" && target.role !== "employee") {
    redirect("/dashboard/employees?error=forbidden");
  }

  await sql`delete from users where id = ${userId}`;

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/employees");
  revalidatePath("/dashboard/orders");
  revalidatePath("/dashboard/tasks");
  revalidatePath("/dashboard/payroll");
  revalidatePath("/dashboard/performance");
  redirect("/dashboard/employees");
}

export async function addFinanceEntryAction(formData: FormData) {
  const actor = await requireAdmin();

  const type = cleanText(formData.get("type"));
  const title = cleanText(formData.get("title"));
  const category = cleanText(formData.get("category"));
  const amount = cleanNumber(formData.get("amount"));
  const currencyCode = cleanText(formData.get("currency"));
  const entryDate = cleanDate(formData.get("entryDate"));
  const notes = cleanText(formData.get("notes"));

  if (!title || !category || !Number.isFinite(amount) || amount <= 0 || !["income", "expense"].includes(type) || !["PKR", "GBP", "USD"].includes(currencyCode)) {
    redirect("/dashboard/finance?error=invalid_finance_entry");
  }

  const rates = await getFinanceExchangeRates();
  const exchangeRate = currencyCode === "PKR" ? 1 : rates[currencyCode as "GBP" | "USD"];
  if (exchangeRate === null) redirect("/dashboard/finance?error=exchange_rate_missing");
  const amountPkr = Math.round(amount * exchangeRate * 100) / 100;
  await sql`
    insert into finance_entries (type, title, category, amount, currency_code, exchange_rate, amount_pkr, entry_date, notes, created_by)
    values (${type}, ${title}, ${category}, ${amount}, ${currencyCode}, ${exchangeRate}, ${amountPkr}, ${entryDate}, ${notes}, ${actor.id})
  `;

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/finance");
  redirect("/dashboard/finance");
}

export async function updateFinanceEntryAction(formData: FormData) {
  await requireAdmin();

  const entryId = cleanNumber(formData.get("entryId"));
  const type = cleanText(formData.get("type"));
  const title = cleanText(formData.get("title"));
  const category = cleanText(formData.get("category"));
  const amount = cleanNumber(formData.get("amount"));
  const currencyCode = cleanText(formData.get("currency"));
  const entryDate = cleanDate(formData.get("entryDate"));
  const notes = cleanText(formData.get("notes"));

  if (!entryId || !title || !category || !Number.isFinite(amount) || amount <= 0 || !["income", "expense"].includes(type) || !["PKR", "GBP", "USD"].includes(currencyCode)) {
    redirect("/dashboard/finance?error=invalid_finance_entry");
  }

  const currentRows = await sql<{ currency_code: string; exchange_rate: string }[]>`
    select currency_code, exchange_rate::text from finance_entries where id=${entryId} limit 1
  `;
  const currentEntry = currentRows[0];
  if (!currentEntry) redirect("/dashboard/finance?error=invalid_finance_entry");
  const rates = await getFinanceExchangeRates();
  const exchangeRate = currencyCode === currentEntry.currency_code
    ? Number(currentEntry.exchange_rate)
    : currencyCode === "PKR"
      ? 1
      : rates[currencyCode as "GBP" | "USD"];
  if (exchangeRate === null) redirect("/dashboard/finance?error=exchange_rate_missing");
  const amountPkr = Math.round(amount * exchangeRate * 100) / 100;
  await sql`
    update finance_entries
    set
      type = ${type},
      title = ${title},
      category = ${category},
      amount = ${amount},
      currency_code = ${currencyCode},
      exchange_rate = ${exchangeRate},
      amount_pkr = ${amountPkr},
      entry_date = ${entryDate},
      notes = ${notes}
    where id = ${entryId}
  `;

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/finance");
  redirect("/dashboard/finance");
}

export async function deleteFinanceEntryAction(formData: FormData) {
  await requireAdmin();
  const entryId = cleanNumber(formData.get("entryId"));

  if (!entryId) {
    redirect("/dashboard/finance?error=invalid_finance_entry");
  }

  await sql`delete from finance_entries where id = ${entryId}`;

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/finance");
  redirect("/dashboard/finance");
}

export async function markAttendanceAction(formData: FormData) {
  const actor = await requireUser();

  const requestedUserId = Number(cleanText(formData.get("userId")) || actor.id);
  const attendanceDate = cleanDate(formData.get("attendanceDate"));
  const notes = cleanText(formData.get("notes"));

  if (actor.role === "employee" && actor.id !== requestedUserId) {
    redirect("/?error=forbidden");
  }

  await sql`
    insert into attendance (user_id, attendance_date, notes)
    values (${requestedUserId}, ${attendanceDate}, ${notes})
    on conflict (user_id, attendance_date) do nothing
  `;

  revalidatePath("/dashboard");
}

export async function markAttendanceByAdminAction(formData: FormData) {
  const actor = await requireAdmin();

  const userId = cleanNumber(formData.get("userId"));
  const attendanceDate = cleanDate(formData.get("attendanceDate"));

  if (!userId || !attendanceDate) {
    redirect("/dashboard/attendance?error=invalid_attendance");
  }

  const users = await sql<{ id: number; role: "super_admin" | "admin" | "employee"; active: boolean }[]>`
    select id, role, active
    from users
    where id = ${userId}
    limit 1
  `;

  const target = users[0];

  if (!target || !target.active || target.role === "super_admin") {
    redirect("/dashboard/attendance?error=invalid_attendance_target");
  }

  if (actor.role !== "super_admin" && target.role === "admin") {
    redirect("/dashboard/attendance?error=forbidden");
  }

  const now = new Date();
  const todayInOffice = getOfficeTodayIsoDate(now);
  const attendanceDecision = getAttendanceDecision(now);
  const holiday = await getAttendanceHoliday(attendanceDate);
  const nonWorkingStatus = getNonWorkingDayStatus(attendanceDate, holiday ? [attendanceDate] : []);

  if (nonWorkingStatus) {
    redirect(`/dashboard/attendance?error=${nonWorkingStatus}_attendance_not_required`);
  }

  if (attendanceDate === todayInOffice && !attendanceDecision.allowed) {
    redirect("/dashboard/attendance?error=attendance_cutoff_passed");
  }

  const existing = await sql<{ id: number }[]>`
    select id
    from attendance_records
    where employee_id = ${userId}
      and timezone(${OFFICE_TIME_ZONE}, check_in_time)::date = ${attendanceDate}::date
    limit 1
  `;

  if (!existing[0]) {
    await sql`
      insert into attendance_records (
        employee_id,
        check_in_time,
        office_radius,
        user_agent,
        status
      )
      values (
        ${userId},
        (${attendanceDate}::date + time '09:00') at time zone ${OFFICE_TIME_ZONE},
        0,
        ${`Marked manually by ${actor.fullName} (${actor.role})`},
        ${attendanceDate === todayInOffice ? attendanceDecision.attendanceStatus : "present"}
      )
    `;
  }

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/attendance");
  revalidatePath("/dashboard/performance");
  redirect("/dashboard/attendance");
}

function isIsoCalendarDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

export async function createAttendanceHolidayAction(formData: FormData) {
  const actor = await requireAdmin();
  const title = cleanText(formData.get("title"));
  const holidayDate = cleanText(formData.get("holidayDate"));

  if (!title || !isIsoCalendarDate(holidayDate)) {
    redirect("/dashboard/attendance?error=invalid_holiday");
  }

  await sql`
    insert into attendance_holidays (title, holiday_date, created_by)
    values (${title}, ${holidayDate}::date, ${actor.id})
    on conflict (holiday_date) do update set title = excluded.title, created_by = excluded.created_by
  `;

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/attendance");
  redirect("/dashboard/attendance");
}

export async function createTaskAction(formData: FormData) {
  const actor = await requireAdmin();

  const assignedTo = cleanNumber(formData.get("assignedTo"));
  const title = cleanText(formData.get("title"));
  const details = cleanText(formData.get("details"));
  const priority = cleanText(formData.get("priority"));

  if (!assignedTo || !title || !["low", "medium", "high"].includes(priority)) {
    redirect("/?error=invalid_task");
  }

  await sql`
    insert into tasks (assigned_to, assigned_by, title, details, priority)
    values (${assignedTo}, ${actor.id}, ${title}, ${details}, ${priority})
  `;

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/tasks");
  revalidatePath("/dashboard/performance");
  redirect("/dashboard/tasks");
}

export async function updateTaskStatusAction(formData: FormData) {
  const actor = await requireUser();

  const taskId = cleanNumber(formData.get("taskId"));
  const status = cleanText(formData.get("status"));
  const description = cleanText(formData.get("description"));
  const minutesSpent = cleanNumber(formData.get("minutesSpent"));

  if (!taskId || !["pending", "working", "completed"].includes(status)) {
    redirect("/?error=invalid_task_status");
  }

  const tasks = await sql<
    {
      id: number;
      assigned_to: number;
    }[]
  >`
    select id, assigned_to
    from tasks
    where id = ${taskId}
    limit 1
  `;

  const task = tasks[0];

  if (!task) {
    redirect("/?error=task_not_found");
  }

  if (actor.role === "employee" && task.assigned_to !== actor.id) {
    redirect("/?error=forbidden");
  }

  await sql`
    update tasks
    set
      status = ${status},
      updated_at = now(),
      completed_at = case when ${status} = 'completed' then now() else null end
    where id = ${taskId}
  `;

  if (description || minutesSpent > 0) {
    await sql`
      insert into task_logs (task_id, user_id, minutes_spent, description)
      values (${taskId}, ${actor.id}, ${Math.max(minutesSpent, 0)}, ${description})
    `;

    if (minutesSpent > 0) {
      await sql`
        update tasks
        set timer_total_minutes = timer_total_minutes + ${minutesSpent}
        where id = ${taskId}
      `;
    }
  }

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/tasks");
  revalidatePath("/dashboard/performance");
}

export async function startTaskTimerAction(formData: FormData) {
  const actor = await requireUser();
  const taskId = cleanNumber(formData.get("taskId"));

  const rows = await sql<
    {
      assigned_to: number;
    }[]
  >`
    select assigned_to from tasks where id = ${taskId} limit 1
  `;

  const task = rows[0];

  if (!task || (actor.role === "employee" && task.assigned_to !== actor.id)) {
    redirect("/?error=forbidden");
  }

  await sql`
    update tasks
    set status = 'working', timer_started_at = now(), updated_at = now()
    where id = ${taskId}
  `;

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/tasks");
}

export async function stopTaskTimerAction(formData: FormData) {
  const actor = await requireUser();
  const taskId = cleanNumber(formData.get("taskId"));
  const description = cleanText(formData.get("description"));

  const rows = await sql<
    {
      assigned_to: number;
      timer_started_at: Date | null;
    }[]
  >`
    select assigned_to, timer_started_at
    from tasks
    where id = ${taskId}
    limit 1
  `;

  const task = rows[0];

  if (!task || (actor.role === "employee" && task.assigned_to !== actor.id)) {
    redirect("/?error=forbidden");
  }

  const minutesSpent = task.timer_started_at
    ? Math.max(
        1,
        Math.round((Date.now() - new Date(task.timer_started_at).getTime()) / 60000),
      )
    : 0;

  await sql`
    update tasks
    set
      timer_total_minutes = timer_total_minutes + ${minutesSpent},
      timer_started_at = null,
      updated_at = now()
    where id = ${taskId}
  `;

  if (minutesSpent > 0 || description) {
    await sql`
      insert into task_logs (task_id, user_id, minutes_spent, description)
      values (${taskId}, ${actor.id}, ${minutesSpent}, ${description || "Timer session recorded."})
    `;
  }

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/tasks");
  revalidatePath("/dashboard/performance");
}

export async function addTaskLogAction(formData: FormData) {
  const actor = await requireUser();
  const taskId = cleanNumber(formData.get("taskId"));
  const description = cleanText(formData.get("description"));
  const minutesSpent = cleanNumber(formData.get("minutesSpent"));

  const rows = await sql<
    {
      assigned_to: number;
    }[]
  >`
    select assigned_to from tasks where id = ${taskId} limit 1
  `;

  const task = rows[0];

  if (!task || (actor.role === "employee" && task.assigned_to !== actor.id)) {
    redirect("/?error=forbidden");
  }

  await sql`
    insert into task_logs (task_id, user_id, minutes_spent, description)
    values (${taskId}, ${actor.id}, ${Math.max(minutesSpent, 0)}, ${description})
  `;

  await sql`
    update tasks
    set timer_total_minutes = timer_total_minutes + ${Math.max(minutesSpent, 0)}, updated_at = now()
    where id = ${taskId}
  `;

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/tasks");
  revalidatePath("/dashboard/performance");
}

export async function createSalaryRecordAction(formData: FormData) {
  await requireAdmin();

  const userId = cleanNumber(formData.get("userId"));
  const cycleMonth = cleanText(formData.get("cycleMonth"));
  const dueDate = cleanDate(formData.get("dueDate"));
  const amount = cleanNumber(formData.get("amount"));

  if (!userId || !cycleMonth || !amount) {
    redirect("/?error=invalid_salary_record");
  }

  const monthStart = `${cycleMonth}-01`;

  await sql`
    insert into salary_payments (user_id, cycle_month, due_date, amount, status)
    values (${userId}, ${monthStart}, ${dueDate}, ${amount}, 'due')
    on conflict (user_id, cycle_month)
    do update set due_date = excluded.due_date, amount = excluded.amount
  `;

  revalidatePath("/dashboard");
}

export async function markSalaryPaidAction(formData: FormData) {
  await requireAdmin();
  const paymentId = cleanNumber(formData.get("paymentId"));

  await sql`
    update salary_payments
    set status = 'paid', paid_on = current_date
    where id = ${paymentId}
  `;

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/payroll");
}

export async function createStaffPaymentAction(formData: FormData) {
  const actor = await requireAdmin();

  const recipientUserId = cleanNumber(formData.get("recipientUserId"));
  const amountPaid = cleanNumber(formData.get("amountPaid"));
  const paidOn = cleanDate(formData.get("paidOn"));
  const primaryEmail = cleanText(formData.get("primaryEmail")).toLowerCase();
  const secondaryEmail = cleanText(formData.get("secondaryEmail")).toLowerCase();
  const accountTitle = cleanText(formData.get("accountTitle"));
  const bankAccountNo = cleanText(formData.get("bankAccountNo"));
  const bankIban = cleanText(formData.get("bankIban")).toUpperCase();
  const bankName = cleanText(formData.get("bankName"));
  const purpose = cleanText(formData.get("purpose"));

  if (!recipientUserId || amountPaid <= 0 || !paidOn || !primaryEmail) {
    redirect("/dashboard/payroll?error=invalid_staff_payment");
  }

  const users = await sql<{
    id: number;
    full_name: string;
    email: string;
    role: "super_admin" | "admin" | "employee";
    active: boolean;
  }[]>`
    select id, full_name, email, role, active
    from users
    where id = ${recipientUserId}
    limit 1
  `;

  const target = users[0];

  if (!target || !target.active || target.role === "super_admin") {
    redirect("/dashboard/payroll?error=invalid_staff_payment_target");
  }

  await sql`
    insert into staff_payments (
      recipient_user_id,
      paid_by_user_id,
      recipient_name,
      recipient_role,
      primary_email,
      secondary_email,
      account_title,
      bank_account_no,
      bank_iban,
      bank_name,
      amount_paid,
      paid_on,
      purpose
    )
    values (
      ${recipientUserId},
      ${actor.id},
      ${target.full_name},
      ${target.role},
      ${primaryEmail},
      ${secondaryEmail || null},
      ${accountTitle || null},
      ${bankAccountNo || null},
      ${bankIban || null},
      ${bankName || null},
      ${amountPaid},
      ${paidOn},
      ${purpose}
    )
  `;

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/payroll");
  revalidatePath(`/dashboard/employees/${recipientUserId}`);
  redirect("/dashboard/payroll");
}

export async function createOrderAction(formData: FormData) {
  const actor = await requireUser();

  const note = cleanText(formData.get("note"));
  const idName = cleanText(formData.get("idName"));
  const bookingDate = cleanDate(formData.get("bookingDate"));
  const deliveryDate = cleanDate(formData.get("deliveryDate"));
  const customerName = cleanText(formData.get("customerName"));
  const address = cleanText(formData.get("address"));
  const postcode = cleanText(formData.get("postcode"));
  const phoneNumber = cleanText(formData.get("phoneNumber"));
  const orderDetails = cleanText(formData.get("orderDetails"));
  const color = cleanText(formData.get("color"));
  const price = cleanNumber(formData.get("price"));
  const deliveryMode = cleanText(formData.get("deliveryMode"));
  const freeDelivery = cleanBoolean(formData.get("freeDelivery"));
  const deliveryPrice = cleanNumber(formData.get("deliveryPrice"));
  const freeParking = cleanBoolean(formData.get("freeParking"));
  const paymentMethod = cleanText(formData.get("paymentMethod"));
  const description = cleanText(formData.get("description"));
  const orderNotes = actor.role === "employee" ? "" : cleanText(formData.get("notes"));
  const supplierId = actor.role === "employee" ? null : cleanNumber(formData.get("supplierId")) || null;
  const profit = null;
  const image = formData.get("image");
  const normalizedFreeDelivery = deliveryMode === "paid" ? false : freeDelivery || deliveryMode === "free";
  const normalizedDeliveryPrice = normalizedFreeDelivery ? 0 : deliveryPrice;
  const total = price + normalizedDeliveryPrice;
  const vendorCost = total;

  if (image instanceof File && image.size > MAX_ORDER_IMAGE_UPLOAD_BYTES) {
    redirect("/dashboard/orders?error=image_too_large");
  }

  if (
    !note ||
    !idName ||
    !bookingDate ||
    !deliveryDate ||
    !customerName ||
    !address ||
    !phoneNumber ||
    !orderDetails ||
    !color ||
    !price ||
    !paymentMethod ||
    !["free", "paid"].includes(deliveryMode) ||
    (!normalizedFreeDelivery && normalizedDeliveryPrice <= 0) ||
    !(image instanceof File) ||
    image.size === 0
  ) {
    redirect("/dashboard/orders?error=invalid_order");
  }

  const safeName = image.name.replace(/[^a-zA-Z0-9.\-_]/g, "-");
  const filePath = `orders/${actor.id}/${Date.now()}-${safeName}`;

  let uploadFailed = false;
  try {
    const upload = await getSupabaseClient().storage.from(getSupabaseBucket()).upload(filePath, image, {
      cacheControl: "3600",
      upsert: false,
      contentType: image.type || "application/octet-stream",
    });
    uploadFailed = Boolean(upload.error);
  } catch {
    uploadFailed = true;
  }
  if (uploadFailed) {
    redirect("/dashboard/orders?error=image_upload_failed");
  }

  await sql`
    insert into orders (
      csr_user_id,
      note,
      id_name,
      booking_date,
      delivery_date,
      customer_name,
      address,
      postcode,
      phone_number,
      order_details,
      color,
      price,
      free_delivery,
      delivery_price,
      free_parking,
      total,
      payment_method,
      description,
      image_url,
      notes,
      supplier_id,
      vendor_cost,
      profit
    )
    values (
      ${actor.id},
      ${note},
      ${idName},
      ${bookingDate},
      ${deliveryDate},
      ${customerName},
      ${address},
      ${postcode},
      ${phoneNumber},
      ${orderDetails},
      ${color},
      ${price},
      ${normalizedFreeDelivery},
      ${normalizedDeliveryPrice},
      ${freeParking},
      ${total},
      ${paymentMethod},
      ${description},
      ${filePath},
      ${orderNotes},
      ${supplierId},
      ${vendorCost},
      ${profit}
    )
  `;

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/orders");
  redirect("/dashboard/orders");
}

export async function createOrderProcessorAction(
  name: string,
): Promise<{ ok: true; processor: { id: number; name: string } } | { ok: false; error: string }> {
  await requireAdmin();
  await ensureDb();

  const cleanName = String(name ?? "").trim().replace(/\s+/g, " ");
  if (!cleanName) return { ok: false, error: "Name is required." };
  if (cleanName.length > 80) return { ok: false, error: "Name must be 80 characters or fewer." };

  const existing = await sql<{ id: number; name: string }[]>`
    select id, name from order_processors where lower(name) = lower(${cleanName}) limit 1
  `;
  if (existing[0]) return { ok: true, processor: existing[0] };

  const rows = await sql<{ id: number; name: string }[]>`
    insert into order_processors (name) values (${cleanName})
    on conflict ((lower(name))) do update set name = order_processors.name
    returning id, name
  `;

  return { ok: true, processor: rows[0] };
}

export async function updateOrderProcessedByAction(
  orderId: number,
  processedById: number | null,
): Promise<{ ok: boolean }> {
  await requireAdmin();
  await ensureDb();

  const validOrderId = Number.isInteger(orderId) && orderId > 0;
  const validProcessorId = processedById === null || (Number.isInteger(processedById) && processedById > 0);
  if (!validOrderId || !validProcessorId) return { ok: false };

  const rows = await sql<{ id: number }[]>`
    update orders
    set processed_by_id = ${processedById}, updated_at = now()
    where id = ${orderId}
      and (${processedById}::integer is null or exists (select 1 from order_processors where id = ${processedById}))
    returning id
  `;

  revalidatePath("/dashboard/orders");
  revalidatePath("/dashboard/order-overview");
  return { ok: rows.length > 0 };
}

export async function updateOrderSupplierAction(formData: FormData) {
  await requireAdmin();

  const orderId = cleanNumber(formData.get("orderId"));
  const rawSupplierId = cleanText(formData.get("supplierId"));
  const supplierId = rawSupplierId ? Number(rawSupplierId) : null;

  if (!orderId || (supplierId !== null && (!Number.isInteger(supplierId) || supplierId < 1))) {
    redirect("/dashboard/orders?error=invalid_supplier");
  }

  await sql`
    update orders
    set supplier_id = ${supplierId}, updated_at = now()
    where id = ${orderId}
      and (${supplierId}::integer is null or exists (select 1 from suppliers where id = ${supplierId}))
  `;

  revalidatePath("/dashboard/orders");
  revalidatePath("/dashboard/order-overview");
}

export async function updateOrderStatusAction(formData: FormData) {
  await requireAdmin();

  const orderId = cleanNumber(formData.get("orderId"));
  const status = cleanText(formData.get("status"));

  if (!orderId || !["pending", "approved", "rejected", "cancelled", "delivered"].includes(status)) {
    redirect("/dashboard/orders?error=invalid_order_status");
  }

  await sql`
    update orders
    set status = ${status}, updated_at = now()
    where id = ${orderId}
  `;

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/orders");
  revalidatePath("/dashboard/cancelled-followups");
}

export async function saveCancelledOrderFollowupAction(formData: FormData) {
  await requireAdmin();

  const orderId = cleanNumber(formData.get("orderId"));
  const status = cleanText(formData.get("followUpStatus"));
  const nextDate = cleanText(formData.get("nextFollowUpDate"));
  const note = cleanText(formData.get("followUpNote"));
  const allowedStatuses = ["not_contacted", "message_sent", "replied", "follow_up_today", "resolved", "not_interested"];
  if (!orderId || !allowedStatuses.includes(status) || (nextDate && !/^\d{4}-\d{2}-\d{2}$/.test(nextDate))) return;

  await ensureDb();
  await sql`
    insert into order_followups (order_id, follow_up_status, next_follow_up_date, last_contacted_at, note, updated_at)
    select id, ${status}, ${nextDate || null}::date,
      case when ${status} in ('message_sent', 'replied') then now() else null end,
      ${note}, now()
    from orders where id = ${orderId} and status = 'cancelled'
    on conflict (order_id) do update set
      follow_up_status = excluded.follow_up_status,
      next_follow_up_date = excluded.next_follow_up_date,
      last_contacted_at = case when excluded.follow_up_status in ('message_sent', 'replied') then now() else order_followups.last_contacted_at end,
      note = excluded.note,
      updated_at = now()
  `;
  await sql`
    insert into order_followup_history (order_id, follow_up_status, next_follow_up_date, note)
    select order_id, follow_up_status, next_follow_up_date, note from order_followups where order_id = ${orderId}
  `;
  revalidatePath("/dashboard/orders");
  revalidatePath("/dashboard/cancelled-followups");
}

export async function createSupplierAction(formData: FormData) {
  await requireAdmin();
  const name = cleanText(formData.get("name"));
  if (!name) redirect("/dashboard/suppliers?error=name_required");
  await sql`insert into suppliers (name, phone, company, address) values (
    ${name}, ${cleanText(formData.get("phone")) || null},
    ${cleanText(formData.get("company")) || null}, ${cleanText(formData.get("address")) || null}
  )`;
  revalidatePath("/dashboard/suppliers");
  redirect("/dashboard/suppliers");
}

export async function updateSupplierAction(formData: FormData) {
  await requireAdmin();
  const id = cleanNumber(formData.get("supplierId"));
  const name = cleanText(formData.get("name"));
  if (!id || !name) redirect("/dashboard/suppliers?error=name_required");
  await sql`update suppliers set name=${name}, phone=${cleanText(formData.get("phone")) || null},
    company=${cleanText(formData.get("company")) || null}, address=${cleanText(formData.get("address")) || null} where id=${id}`;
  revalidatePath("/dashboard/suppliers");
  revalidatePath(`/dashboard/suppliers/${id}`);
  redirect(`/dashboard/suppliers/${id}`);
}

export async function deleteSupplierAction(formData: FormData) {
  await requireAdmin();
  const id = cleanNumber(formData.get("supplierId"));
  if (!id) redirect("/dashboard/suppliers?error=invalid_supplier");
  await sql`delete from suppliers where id=${id}`;
  revalidatePath("/dashboard");
  revalidatePath("/dashboard/orders");
  revalidatePath("/dashboard/suppliers");
  redirect("/dashboard/suppliers");
}

export async function updateOrderCommissionAction(formData: FormData) {
  await requireAdmin();

  const orderId = cleanNumber(formData.get("orderId"));
  const commissionAmount = cleanNumber(formData.get("commissionAmount"));

  if (!orderId || commissionAmount < 0) {
    redirect("/dashboard/orders?error=invalid_order_commission");
  }

  const rows = await sql<{ status: string; csr_role: "admin" | "employee" | "super_admin" }[]>`
    select o.status, u.role as csr_role
    from orders o
    join users u on u.id = o.csr_user_id
    where o.id = ${orderId}
    limit 1
  `;

  const order = rows[0];

  if (!order || order.status !== "delivered" || order.csr_role !== "employee") {
    redirect("/dashboard/orders?error=commission_requires_delivered");
  }

  await sql`
    update orders
    set commission_amount = ${commissionAmount}, updated_at = now()
    where id = ${orderId}
  `;

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/orders");
  redirect(`/dashboard/orders?modal=details&order=${orderId}`);
}

export async function updateOrderVendorFinanceAction(formData: FormData) {
  await requireAdmin();
  const orderId = cleanNumber(formData.get("orderId"));
  const profitRaw = cleanText(formData.get("profit"));
  const profit = profitRaw ? Number(profitRaw) : null;
  const profitReceived = formData.getAll("profitReceived").includes("true");
  if (!orderId || (profit !== null && (!Number.isFinite(profit) || profit < 0))) {
    redirect(`/dashboard/orders?modal=details&order=${orderId}&error=invalid_vendor_finance`);
  }
  const orderRows = await sql<{ status: string; total: string; existing_profit: string | null }[]>`select status, total::text, profit::text as existing_profit from orders where id=${orderId} limit 1`;
  const order = orderRows[0];
  if (!order || (profit !== null && order.status !== "delivered")) {
    redirect(`/dashboard/orders?modal=details&order=${orderId}&error=profit_requires_delivered`);
  }
  if (profitReceived && profit === null && order.existing_profit === null) {
    redirect(`/dashboard/orders?modal=details&order=${orderId}&error=profit_required_for_received`);
  }
  if (profit !== null && profit > Number(order.total)) {
    redirect(`/dashboard/orders?modal=details&order=${orderId}&error=invalid_vendor_finance`);
  }
  await sql`
    update orders set
      profit = coalesce(${profit}, profit),
      profit_received = ${profitReceived},
      vendor_cost = case when ${profit}::numeric is null then vendor_cost else total - ${profit} end,
      updated_at = now()
    where id = ${orderId}
  `;
  revalidatePath("/dashboard");
  revalidatePath("/dashboard/orders");
  redirect(`/dashboard/orders?modal=details&order=${orderId}`);
}

export async function updateOrderAction(formData: FormData) {
  const actor = await requireUser();

  const orderId = cleanNumber(formData.get("orderId"));
  const note = cleanText(formData.get("note"));
  const idName = cleanText(formData.get("idName"));
  const bookingDate = cleanDate(formData.get("bookingDate"));
  const deliveryDate = cleanDate(formData.get("deliveryDate"));
  const customerName = cleanText(formData.get("customerName"));
  const address = cleanText(formData.get("address"));
  const postcode = cleanText(formData.get("postcode"));
  const phoneNumber = cleanText(formData.get("phoneNumber"));
  const orderDetails = cleanText(formData.get("orderDetails"));
  const color = cleanText(formData.get("color"));
  const price = cleanNumber(formData.get("price"));
  const deliveryMode = cleanText(formData.get("deliveryMode"));
  const freeDelivery = cleanBoolean(formData.get("freeDelivery"));
  const deliveryPrice = cleanNumber(formData.get("deliveryPrice"));
  const freeParking = cleanBoolean(formData.get("freeParking"));
  const paymentMethod = cleanText(formData.get("paymentMethod"));
  const description = cleanText(formData.get("description"));
  const image = formData.get("image");
  const orderNotes = actor.role === "employee" ? null : cleanText(formData.get("notes"));
  const supplierId = cleanNumber(formData.get("supplierId")) || null;
  const normalizedFreeDelivery = deliveryMode === "paid" ? false : freeDelivery || deliveryMode === "free";
  const normalizedDeliveryPrice = normalizedFreeDelivery ? 0 : deliveryPrice;
  const total = price + normalizedDeliveryPrice;

  if (image instanceof File && image.size > MAX_ORDER_IMAGE_UPLOAD_BYTES) {
    redirect(`/dashboard/orders?modal=edit-order&order=${orderId}&error=image_too_large`);
  }

  if (
    !orderId ||
    !note ||
    !idName ||
    !bookingDate ||
    !deliveryDate ||
    !customerName ||
    !address ||
    !phoneNumber ||
    !orderDetails ||
    !color ||
    !price ||
    !paymentMethod ||
    !["free", "paid"].includes(deliveryMode) ||
    (!normalizedFreeDelivery && normalizedDeliveryPrice <= 0) ||
    (image !== null && !(image instanceof File)) ||
    (image instanceof File && image.size > MAX_ORDER_IMAGE_UPLOAD_BYTES)
  ) {
    redirect(`/dashboard/orders?modal=edit-order&order=${orderId}&error=invalid_order`);
  }

  const rows = await sql<{ csr_user_id: number }[]>`
    select csr_user_id
    from orders
    where id = ${orderId}
    limit 1
  `;

  const order = rows[0];

  if (!order || (actor.role === "employee" && order.csr_user_id !== actor.id)) {
    redirect("/dashboard/orders?error=forbidden");
  }

  let replacementImagePath: string | null = null;
  if (image instanceof File && image.size > 0) {
    const safeName = image.name.replace(/[^a-zA-Z0-9.\-_]/g, "-");
    replacementImagePath = `orders/${actor.id}/${Date.now()}-${safeName}`;
    let uploadFailed = false;
    try {
      const upload = await getSupabaseClient().storage.from(getSupabaseBucket()).upload(replacementImagePath, image, {
        cacheControl: "3600",
        upsert: false,
        contentType: image.type || "application/octet-stream",
      });
      uploadFailed = Boolean(upload.error);
    } catch {
      uploadFailed = true;
    }
    if (uploadFailed) redirect(`/dashboard/orders?modal=edit-order&order=${orderId}&error=image_upload_failed`);
  }

  await sql`
    update orders
    set
      note = ${note},
      id_name = ${idName},
      booking_date = ${bookingDate},
      delivery_date = ${deliveryDate},
      customer_name = ${customerName},
      address = ${address},
      postcode = ${postcode},
      phone_number = ${phoneNumber},
      order_details = ${orderDetails},
      color = ${color},
      price = ${price},
      free_delivery = ${normalizedFreeDelivery},
      delivery_price = ${normalizedDeliveryPrice},
      free_parking = ${freeParking},
      total = ${total},
      vendor_cost = case when profit is null then vendor_cost else ${total} - profit end,
      payment_method = ${paymentMethod},
      description = ${description},
      image_url = coalesce(${replacementImagePath}, image_url),
      notes = coalesce(${orderNotes}, notes),
      supplier_id = case when ${actor.role === "employee"} then supplier_id else ${supplierId} end,
      updated_at = now()
    where id = ${orderId}
  `;

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/orders");
  redirect(`/dashboard/orders?modal=details&order=${orderId}`);
}

export async function deleteOrderAction(formData: FormData) {
  const actor = await requireUser();
  const orderId = cleanNumber(formData.get("orderId"));

  if (!orderId) {
    redirect("/dashboard/orders?error=invalid_order");
  }

  const rows = await sql<{ csr_user_id: number }[]>`
    select csr_user_id
    from orders
    where id = ${orderId}
    limit 1
  `;

  const order = rows[0];

  if (!order || (actor.role === "employee" && order.csr_user_id !== actor.id)) {
    redirect("/dashboard/orders?error=forbidden");
  }

  await sql`delete from orders where id = ${orderId}`;

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/orders");
  redirect("/dashboard/orders");
}

export async function createFacebookIdAction(formData: FormData) {
  const actor = await requireUser();

  if (actor.role === "employee" && !actor.canManagePages) {
    redirect("/dashboard/facebook-ids?error=forbidden");
  }

  const validation = validateFacebookIdRow({
    email: cleanText(formData.get("email")),
    facebookPassword: cleanText(formData.get("facebookPassword")),
    emailPassword: cleanText(formData.get("emailPassword")),
  });

  if (!validation.valid) {
    redirect(`/dashboard/facebook-ids?modal=new-id&error=${encodeURIComponent(validation.reason)}`);
  }

  const assignedTo = actor.role === "employee" ? actor.id : null;

  await sql`
    insert into facebook_ids (email, facebook_password, email_password, assigned_to)
    values (${validation.data.email}, ${validation.data.facebookPassword}, ${validation.data.emailPassword}, ${assignedTo})
    on conflict (email) do nothing
  `;

  revalidatePath("/dashboard/facebook-ids");
  redirect("/dashboard/facebook-ids");
}

export async function updateFacebookIdAction(formData: FormData) {
  await requireAdmin();

  const facebookIdId = cleanNumber(formData.get("facebookIdId"));

  const validation = validateFacebookIdRow({
    email: cleanText(formData.get("email")),
    facebookPassword: cleanText(formData.get("facebookPassword")),
    emailPassword: cleanText(formData.get("emailPassword")),
  });

  if (!facebookIdId || !validation.valid) {
    redirect(
      `/dashboard/facebook-ids?modal=edit-id&facebookId=${facebookIdId}&error=${encodeURIComponent(
        !facebookIdId ? "Invalid record" : (validation as { reason: string }).reason,
      )}`,
    );
  }

  await sql`
    update facebook_ids
    set
      email = ${validation.data.email},
      facebook_password = ${validation.data.facebookPassword},
      email_password = ${validation.data.emailPassword},
      updated_at = now()
    where id = ${facebookIdId}
  `;

  revalidatePath("/dashboard/facebook-ids");
  redirect("/dashboard/facebook-ids");
}

export async function deleteFacebookIdAction(formData: FormData) {
  await requireAdmin();
  const facebookIdId = cleanNumber(formData.get("facebookIdId"));

  if (!facebookIdId) {
    redirect("/dashboard/facebook-ids?error=invalid_facebook_id");
  }

  await sql`delete from facebook_ids where id = ${facebookIdId}`;

  revalidatePath("/dashboard/facebook-ids");
  redirect("/dashboard/facebook-ids");
}

export async function assignFacebookIdAction(formData: FormData) {
  await requireAdmin();

  const facebookIdId = cleanNumber(formData.get("facebookIdId"));
  const rawAssignee = cleanText(formData.get("assigneeId"));

  if (!facebookIdId) {
    redirect("/dashboard/facebook-ids?error=invalid_assignment");
  }

  if (!rawAssignee || rawAssignee === "free") {
    await sql`
      update facebook_ids
      set assigned_to = null, updated_at = now()
      where id = ${facebookIdId}
    `;

    revalidatePath("/dashboard/facebook-ids");
    redirect("/dashboard/facebook-ids");
  }

  const assigneeId = Number(rawAssignee);

  if (!assigneeId) {
    redirect("/dashboard/facebook-ids?error=invalid_assignment");
  }

  const users = await sql<{ id: number; active: boolean; role: "super_admin" | "admin" | "employee" }[]>`
    select id, active, role
    from users
    where id = ${assigneeId}
    limit 1
  `;

  const target = users[0];

  if (!target || !target.active || target.role === "super_admin") {
    redirect("/dashboard/facebook-ids?error=invalid_assignment_target");
  }

  await sql`
    update facebook_ids
    set assigned_to = ${assigneeId}, updated_at = now()
    where id = ${facebookIdId}
  `;

  revalidatePath("/dashboard/facebook-ids");
  redirect("/dashboard/facebook-ids");
}

function cleanIdList(formData: FormData, field: string) {
  return formData
    .getAll(field)
    .map((value) => Number(String(value).trim()))
    .filter((value) => Number.isInteger(value) && value > 0);
}

export async function bulkAssignFacebookIdsAction(formData: FormData) {
  await requireAdmin();

  const facebookIdIds = cleanIdList(formData, "facebookIdIds");
  const rawAssignee = cleanText(formData.get("assigneeId"));

  if (facebookIdIds.length === 0) {
    return { error: "invalid_assignment" as const };
  }

  if (!rawAssignee || rawAssignee === "free") {
    await sql`
      update facebook_ids
      set assigned_to = null, updated_at = now()
      where id in ${sql(facebookIdIds)}
    `;

    revalidatePath("/dashboard/facebook-ids");
    return { error: null };
  }

  const assigneeId = Number(rawAssignee);

  if (!assigneeId) {
    return { error: "invalid_assignment" as const };
  }

  const users = await sql<{ id: number; active: boolean; role: "super_admin" | "admin" | "employee" }[]>`
    select id, active, role
    from users
    where id = ${assigneeId}
    limit 1
  `;

  const target = users[0];

  if (!target || !target.active || target.role === "super_admin") {
    return { error: "invalid_assignment_target" as const };
  }

  await sql`
    update facebook_ids
    set assigned_to = ${assigneeId}, updated_at = now()
    where id in ${sql(facebookIdIds)}
  `;

  revalidatePath("/dashboard/facebook-ids");
  return { error: null };
}

export async function bulkDeleteFacebookIdsAction(formData: FormData) {
  await requireAdmin();

  const facebookIdIds = cleanIdList(formData, "facebookIdIds");

  if (facebookIdIds.length === 0) {
    return { error: "invalid_facebook_id" as const };
  }

  await sql`delete from facebook_ids where id in ${sql(facebookIdIds)}`;

  revalidatePath("/dashboard/facebook-ids");
  return { error: null };
}

export async function updateFacebookIdStatusAction(formData: FormData) {
  await requireAdmin();

  const facebookIdId = cleanNumber(formData.get("facebookIdId"));

  if (!facebookIdId) {
    redirect("/dashboard/facebook-ids?error=invalid_facebook_id");
  }

  const status = formData
    .getAll("status")
    .map((value) => cleanText(value))
    .filter((value) => value.length > 0);

  await sql`
    update facebook_ids
    set status = ${status}, updated_at = now()
    where id = ${facebookIdId}
  `;

  revalidatePath("/dashboard/facebook-ids");
  redirect("/dashboard/facebook-ids");
}

export async function unassignFacebookIdAction(formData: FormData) {
  await requireAdmin();
  const facebookIdId = cleanNumber(formData.get("facebookIdId"));

  if (!facebookIdId) {
    redirect("/dashboard/facebook-ids?error=invalid_facebook_id");
  }

  await sql`
    update facebook_ids
    set assigned_to = null, updated_at = now()
    where id = ${facebookIdId}
  `;

  revalidatePath("/dashboard/facebook-ids");
  redirect("/dashboard/facebook-ids");
}

async function requirePageManageAccess(facebookIdId: number) {
  const actor = await requireUser();

  if (actor.role === "employee" && !actor.canManagePages) {
    redirect("/dashboard/facebook-ids?error=forbidden");
  }

  const record = await assertFacebookIdAccess(actor, facebookIdId);

  if (!record) {
    redirect("/dashboard/facebook-ids?error=forbidden");
  }

  return actor;
}

export async function addFacebookPageAction(formData: FormData) {
  const facebookIdId = cleanNumber(formData.get("facebookIdId"));
  const name = cleanText(formData.get("name"));
  const password = cleanText(formData.get("password"));

  if (!facebookIdId) {
    redirect("/dashboard/facebook-ids?error=invalid_facebook_id");
  }

  await requirePageManageAccess(facebookIdId);

  if (!name || !password) {
    redirect(`/dashboard/facebook-ids?modal=pages&facebookId=${facebookIdId}&error=invalid_page`);
  }

  await sql`
    insert into facebook_id_pages (facebook_id_id, name, password)
    values (${facebookIdId}, ${name}, ${password})
  `;

  revalidatePath("/dashboard/facebook-ids");
  redirect(`/dashboard/facebook-ids?modal=pages&facebookId=${facebookIdId}`);
}

export async function updateFacebookPageAction(formData: FormData) {
  const facebookIdId = cleanNumber(formData.get("facebookIdId"));
  const pageId = cleanNumber(formData.get("pageId"));
  const name = cleanText(formData.get("name"));
  const password = cleanText(formData.get("password"));

  if (!facebookIdId || !pageId) {
    redirect("/dashboard/facebook-ids?error=invalid_facebook_id");
  }

  await requirePageManageAccess(facebookIdId);

  if (!name || !password) {
    redirect(`/dashboard/facebook-ids?modal=pages&facebookId=${facebookIdId}&error=invalid_page`);
  }

  await sql`
    update facebook_id_pages
    set name = ${name}, password = ${password}
    where id = ${pageId} and facebook_id_id = ${facebookIdId}
  `;

  revalidatePath("/dashboard/facebook-ids");
  redirect(`/dashboard/facebook-ids?modal=pages&facebookId=${facebookIdId}`);
}

export async function deleteFacebookPageAction(formData: FormData) {
  const facebookIdId = cleanNumber(formData.get("facebookIdId"));
  const pageId = cleanNumber(formData.get("pageId"));

  if (!facebookIdId || !pageId) {
    redirect("/dashboard/facebook-ids?error=invalid_facebook_id");
  }

  await requirePageManageAccess(facebookIdId);

  await sql`
    delete from facebook_id_pages
    where id = ${pageId} and facebook_id_id = ${facebookIdId}
  `;

  revalidatePath("/dashboard/facebook-ids");
  redirect(`/dashboard/facebook-ids?modal=pages&facebookId=${facebookIdId}`);
}

const FACEBOOK_CSV_HEADERS = {
  email: "Email *",
  facebookPassword: "Facebook Password *",
  emailPassword: "Email/Gmail Password",
};

export type FacebookImportResult = {
  totalRows: number;
  successCount: number;
  duplicateCount: number;
  invalidCount: number;
  failedRows: { row: number; email: string; reason: string }[];
  duplicateRows: { row: number; email: string; reason: string }[];
};

export async function importFacebookIdsCsvAction(formData: FormData) {
  await requireAdmin();

  const file = formData.get("file");

  if (!(file instanceof File) || file.size === 0) {
    redirect("/dashboard/facebook-ids?modal=import-csv&error=missing_file");
  }

  const buffer = await file.arrayBuffer();
  let rows: string[][];

  try {
    rows = await parseTabularFile(buffer);
  } catch {
    redirect("/dashboard/facebook-ids?modal=import-csv&error=unreadable_file");
  }

  if (rows.length === 0) {
    redirect("/dashboard/facebook-ids?modal=import-csv&error=empty_file");
  }

  const header = rows[0].map((cell) => cell.trim());
  const emailIndex = findCsvColumnIndex(header, FACEBOOK_CSV_HEADERS.email);
  const facebookPasswordIndex = findCsvColumnIndex(header, FACEBOOK_CSV_HEADERS.facebookPassword);
  const emailPasswordIndex = findCsvColumnIndex(header, FACEBOOK_CSV_HEADERS.emailPassword);

  if (emailIndex === -1 || facebookPasswordIndex === -1 || emailPasswordIndex === -1) {
    redirect("/dashboard/facebook-ids?modal=import-csv&error=invalid_headers");
  }

  const dataRows = rows.slice(1).filter((cells) => cells.some((cell) => cell.trim() !== ""));

  const existingEmailRows = await sql<{ email: string }[]>`
    select lower(email) as email from facebook_ids
  `;
  const existingEmails = new Set(existingEmailRows.map((row: { email: string }) => row.email));
  const seenInFile = new Set<string>();

  const failedRows: FacebookImportResult["failedRows"] = [];
  const duplicateRows: FacebookImportResult["duplicateRows"] = [];
  const toInsert: { email: string; facebookPassword: string | null; emailPassword: string | null }[] = [];

  dataRows.forEach((cells, index) => {
    const rowNumber = index + 2;
    const emailRaw = (cells[emailIndex] ?? "").trim();

    const validation = validateFacebookIdRow({
      email: cells[emailIndex] ?? "",
      facebookPassword: cells[facebookPasswordIndex] ?? "",
      emailPassword: cells[emailPasswordIndex] ?? "",
    });

    if (!validation.valid) {
      failedRows.push({ row: rowNumber, email: emailRaw, reason: validation.reason });
      return;
    }

    const normalizedEmail = validation.data.email.toLowerCase();

    if (existingEmails.has(normalizedEmail) || seenInFile.has(normalizedEmail)) {
      duplicateRows.push({ row: rowNumber, email: validation.data.email, reason: "Duplicate email" });
      return;
    }

    seenInFile.add(normalizedEmail);
    toInsert.push(validation.data);
  });

  if (toInsert.length > 0) {
    await sql`
      insert into facebook_ids ${sql(
        toInsert.map((item) => ({
          email: item.email,
          facebook_password: item.facebookPassword,
          email_password: item.emailPassword,
        })),
        "email",
        "facebook_password",
        "email_password",
      )}
    `;
  }

  const result: FacebookImportResult = {
    totalRows: dataRows.length,
    successCount: toInsert.length,
    duplicateCount: duplicateRows.length,
    invalidCount: failedRows.length,
    failedRows,
    duplicateRows,
  };

  const importRef = crypto.randomUUID();

  await sql`
    insert into app_settings (key, value, updated_at)
    values (${`import_result:${importRef}`}, ${JSON.stringify(result)}, now())
    on conflict (key) do update set value = excluded.value, updated_at = now()
  `;

  revalidatePath("/dashboard/facebook-ids");
  redirect(`/dashboard/facebook-ids?importResult=${importRef}`);
}
