// Milestone 208: Analytics page actions. Delegated once (the page is
// re-rendered on every navigation): period filter, CSV export of any table,
// and the manual advertising spend entries.

import { createAdSpend, deleteAdSpend } from "./api/adminAnalyticsApi.js";
import { setPendingAdminMessage } from "./adminGuard.js";
import { rerenderCurrentRoute } from "./router.js";
import { navigateTo } from "./navigation.js";
import { ApiError } from "./apiClient.js";

let wired = false;

function errorText(error) {
  return error instanceof ApiError ? error.message : "Could not reach the server. Please try again.";
}

// A value that a spreadsheet would run as a formula is prefixed with '.
export function csvEscape(value) {
  let text = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function tableToCsv(tableEl) {
  const rows = [];
  rows.push([...tableEl.querySelectorAll("thead th")].map((th) => csvEscape(th.textContent.trim())).join(","));
  for (const tr of tableEl.querySelectorAll("tbody tr")) {
    rows.push([...tr.querySelectorAll("td")].map((td) => csvEscape(td.dataset.csv ?? td.textContent.trim())).join(","));
  }
  return rows.join("\r\n");
}

function downloadCsv(button) {
  const tableEl = document.getElementById(button.dataset.table);
  if (!tableEl) return;
  const params = new URLSearchParams(window.location.search);
  const period = params.get("period") === "custom" ? `${params.get("from")}_to_${params.get("to")}` : params.get("period") || "last_30_days";
  const blob = new Blob([`﻿${tableToCsv(tableEl)}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `seasonedz-${button.dataset.filename || "report"}-${period}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function applyPeriod(form) {
  const period = form.querySelector("[name=period]")?.value || "last_30_days";
  const params = new URLSearchParams();
  params.set("tab", form.dataset.tab || "overview");
  params.set("period", period);
  if (period === "custom") {
    params.set("from", form.querySelector("[name=from]")?.value || "");
    params.set("to", form.querySelector("[name=to]")?.value || "");
  }
  navigateTo(`/admin/analytics?${params.toString()}`);
}

async function saveSpend(form) {
  const banner = form.querySelector("[data-analytics-spend-banner]");
  if (banner) banner.hidden = true;
  const value = (name) => form.querySelector(`[name=${name}]`)?.value ?? "";
  const button = form.querySelector('button[type="submit"]');
  if (button) button.disabled = true;
  try {
    await createAdSpend({ spendDate: value("spendDate"), platform: value("platform"), campaign: value("campaign"), amount: value("amount"), notes: value("notes") });
    setPendingAdminMessage("Advertising spend saved.");
    rerenderCurrentRoute();
  } catch (error) {
    if (banner) {
      banner.hidden = false;
      banner.textContent = errorText(error);
    }
  } finally {
    if (button) button.disabled = false;
  }
}

async function removeSpend(button) {
  if (!window.confirm("Delete this advertising spend entry?")) return;
  button.disabled = true;
  try {
    await deleteAdSpend(button.dataset.spendId);
    setPendingAdminMessage("Advertising spend deleted.");
    rerenderCurrentRoute();
  } catch (error) {
    button.disabled = false;
    window.alert(errorText(error));
  }
}

export function setupAdminAnalyticsActions() {
  if (wired) return;
  wired = true;

  document.addEventListener("submit", (event) => {
    const periodForm = event.target.closest?.("[data-analytics-period-form]");
    if (periodForm) {
      event.preventDefault();
      applyPeriod(periodForm);
      return;
    }
    const spendForm = event.target.closest?.("[data-analytics-spend-form]");
    if (spendForm) {
      event.preventDefault();
      saveSpend(spendForm);
    }
  });

  document.addEventListener("change", (event) => {
    if (event.target.id !== "analyticsPeriod") return;
    const dates = event.target.closest("form")?.querySelector("[data-analytics-custom-dates]");
    if (dates) dates.hidden = event.target.value !== "custom";
  });

  document.addEventListener("click", (event) => {
    const csv = event.target.closest?.('[data-action="analytics-csv"]');
    if (csv) {
      downloadCsv(csv);
      return;
    }
    const del = event.target.closest?.('[data-action="analytics-delete-spend"]');
    if (del) removeSpend(del);
  });
}
