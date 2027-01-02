"use strict";

// The existing KK9 public availability Sheet and Apps Script endpoint.
// Keep the facility name and request/response payload contract unchanged.
const PUBLIC_SHEET_ID = "1dW5ZoThMFzC4LJ_RJ52Ro9cYqLR-tQPIIYbUb8db4gA";
const APPS_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbwupW8JXEzS1_eDJsWK-aZapz-qHCuogc9F_qd_84HvhM7ngIFIAYrnAttcEd6J5k3R/exec";
const SLOT_INTERVAL = 30;
// Google sign-in for bookers (same OAuth client as the admin page). The server checks every token.
const GOOGLE_CLIENT_ID = "396194489489-6lc1g1gprmdi5lfvgfj210p14iu10m2i.apps.googleusercontent.com";
const AUTH_KEY = "reserveq_auth";

const DEMO_MODE = false;
let contactEmail = "";
let maxDaysAhead = 0;
let oneBlockPerDay = true; // Booking rules: each day's times must be back-to-back
const KL_ZONE = "Asia/Kuala_Lumpur";
const CATALOG = {
  "DEWAN SRI TANJUNG": { title: "Dewan Sri Tanjung", category: "Hall", filter: "hall" },
  "BILIK TEKNIKAL": { title: "Bilik Teknikal", category: "Room", filter: "room" },
  "STOR SUKAN": { title: "Stor Sukan", category: "Storage", filter: "store" },
  "COURT FUTSAL": { title: "Court Futsal", category: "Sports court", filter: "sports" },
  "COURT BOLA JARING/BOLA BALING": { title: "Court Bola Jaring/Bola Baling", category: "Sports court", filter: "sports" },
  "COURT BOLA KERANJANG": { title: "Court Bola Keranjang", category: "Sports court", filter: "sports" },
  "COURT BOLA TAMPAR": { title: "Court Bola Tampar", category: "Sports court", filter: "sports" },
  "COURT TENIS": { title: "Court Tenis", category: "Sports court", filter: "sports" },
  "COURT SQUASH": { title: "Court Squash", category: "Sports court", filter: "sports" },
  "COURT TAKRAW": { title: "Court Takraw", category: "Sports court", filter: "sports" },
  "SURAU": { title: "Surau", category: "Prayer room", filter: "surau" }
};
// Facility photos are added by managers in the admin page (Settings → Facilities) and stored in Google Drive.
const MAX_FACILITY_PHOTOS = 5;
function photoSources(id, width) {
  // The second address is tried when the first one does not load.
  return [`https://lh3.googleusercontent.com/d/${id}=w${width}`, `https://drive.google.com/thumbnail?id=${id}&sz=w${width}`];
}

const $ = id => document.getElementById(id);
const pages = Object.fromEntries(["facility", "facilityDetail", "booking", "details", "success", "status", "faq", "login"].map(name => [name, $(name + "Page")]));
const startDate = $("startDate"), endDate = $("endDate"), bookingForm = $("bookingForm");
let facilities = [];
let selectedFacility = null;
let detailedFacility = null;
let selectedStartDate = "";
let selectedEndDate = "";
let selectedDay = "";
let currentBookingsByDate = {};
let selectedSlotsByDate = {};
let heldSlots = {}; // The selection while new dates are being loaded or corrected.
let maxBlocksPerBooking = 0; // Booking rules limit; 0 = not known, the server still checks.
let maintenanceMode = false;
let closures = []; // Closed dates set by managers: { facility ("ALL" = every one), from, to, reason }
let myBookings = []; // The newest bookings of the person logged in, for the weekly limit
let myBlocked = ""; // Why this person can't make new bookings, or "". The server makes the same check.
let myActive = { count: 0, limit: 0 }; // Active bookings of the person logged in; limit 0 = no limit
let currentFilter = "all";
let faqFilter = "all";
let availabilityRequest = 0;
let detailRequest = 0;
let lastBookingId = "";
let submitting = false;

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}
function icon(name, size = 16) {
  const image = document.createElement("img");
  image.src = `assets/icons/${name}.svg`;
  image.alt = "";
  image.width = size;
  image.height = size;
  return image;
}
function setText(id, text) { $(id).textContent = text; }
function showMessage(id, text, kind = "error") {
  const node = $(id);
  node.className = "message " + kind;
  node.textContent = text;
}
function hideMessage(id) { $(id).classList.add("hidden"); }
function normalizeName(name) { return String(name).trim().toUpperCase().replace(/\s*\/\s*/g, "/"); }
// Category set by managers (Settings → Facilities). It wins when it differs from the list above.
const CATEGORY_INFO = { HALL: { category: "Hall", filter: "hall" }, ROOM: { category: "Room", filter: "room" }, COURT: { category: "Sports court", filter: "sports" }, SURAU: { category: "Prayer room", filter: "surau" }, STORE: { category: "Storage", filter: "store" }, OTHER: { category: "Facility", filter: "other" } };
const facilityCategories = {};
function facilityInfo(name) {
  const key = normalizeName(name), known = CATALOG[key], set = CATEGORY_INFO[facilityCategories[key]];
  if (known && (!set || set.filter === known.filter)) return known;
  return Object.assign({ title: known ? known.title : name }, set || CATEGORY_INFO.OTHER);
}
function title(facility) { return facilityInfo(facility.facility).title; }
function hours(facility) {
  return facility.openingTime && facility.closingTime ? `${facility.openingTime} - ${facility.closingTime}` : "Hours to be confirmed";
}
function dateISO(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
function todayKL() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: KL_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date()).filter(p => p.type !== "literal").map(p => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
function parseDateOnly(value) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const date = new Date(+match[1], +match[2] - 1, +match[3]);
  return dateISO(date) === value ? date : null;
}
function addDay(date, count) {
  const result = new Date(date);
  result.setDate(result.getDate() + count);
  return result;
}
function rangeDates(start, end) {
  const first = parseDateOnly(start), last = parseDateOnly(end), dates = [];
  if (!first || !last || first > last) return dates;
  for (let date = first; date <= last; date = addDay(date, 1)) dates.push(dateISO(date));
  return dates;
}
function dateLabel(date, includeYear = false) {
  return parseDateOnly(date)?.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", ...(includeYear ? { year: "numeric" } : {}) }) || date;
}
function timeToMinutes(value) {
  const parts = String(value || "").match(/^(\d{1,2}):(\d{2})$/);
  if (!parts) return null;
  const h = Number(parts[1]), m = Number(parts[2]);
  return h >= 0 && h <= 23 && m >= 0 && m < 60 ? h * 60 + m : null;
}
function timeString(minutes) { return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`; }
function currentMinuteKL() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: KL_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).filter(p => p.type !== "literal").map(p => [p.type, p.value]));
  return Number(parts.hour) * 60 + Number(parts.minute);
}
function getCellValue(cell) { return cell?.f ?? cell?.v ?? ""; }
function normalizeSheetTime(cell) {
  if (!cell) return "";
  if (Array.isArray(cell.v) && cell.v.length >= 2) return timeString(Number(cell.v[0]) * 60 + Number(cell.v[1]));
  const raw = String(cell.v ?? "").trim();
  const gviz = raw.match(/^Date\(\d+,\d+,\d+,(\d+),(\d+),(\d+)\)$/);
  if (gviz) return timeString(Number(gviz[1]) * 60 + Number(gviz[2]));
  for (const value of [String(cell.f ?? "").trim(), raw]) {
    const twelveHour = value.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)$/i);
    if (twelveHour) return timeString((Number(twelveHour[1]) % 12 + (twelveHour[3].toUpperCase() === "PM" ? 12 : 0)) * 60 + Number(twelveHour[2]));
    const twentyFourHour = value.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
    if (twentyFourHour) return timeString(Number(twentyFourHour[1]) * 60 + Number(twentyFourHour[2]));
  }
  return "";
}
function parseSheetDate(cell) {
  if (!cell) return "";
  const raw = String(cell.v ?? "");
  const match = raw.match(/^Date\((\d+),(\d+),(\d+)\)$/);
  if (match) return dateISO(new Date(Number(match[1]), Number(match[2]), Number(match[3])));
  const value = String(getCellValue(cell));
  if (parseDateOnly(value)) return value;
  const usDate = value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (usDate) return dateISO(new Date(Number(usDate[3]), Number(usDate[1]) - 1, Number(usDate[2])));
  return "";
}
async function fetchGviz(sheetName) {
  const url = `https://docs.google.com/spreadsheets/d/${PUBLIC_SHEET_ID}/gviz/tq?sheet=${encodeURIComponent(sheetName)}&tqx=out:json&_=${Date.now()}`;
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error("Google Sheets HTTP " + response.status);
  const text = await response.text();
  const data = JSON.parse(text.substring(text.indexOf("(") + 1, text.lastIndexOf(")")));
  if (!data || !data.table || !Array.isArray(data.table.rows)) throw new Error("Unexpected data from Google Sheets.");
  return data;
}
// The latest day that can be booked (max_days_ahead in Settings), or "" for no limit.
function lastBookableDay() {
  return maxDaysAhead > 0 ? dateISO(addDay(parseDateOnly(todayKL()), maxDaysAhead)) : "";
}
function applyDateLimits() {
  const max = lastBookableDay();
  [$("searchDate"), startDate, endDate].forEach(input => { if (max) input.max = max; else input.removeAttribute("max"); });
}
function parseFacilities(data) {
  return data.table.rows.map(row => {
    const cells = row.c || [], facility = String(getCellValue(cells[0])).trim();
    if (!facility || facility.toLowerCase() === "facility") return null;
    const status = String(getCellValue(cells[3]) || "ACTIVE").trim().toUpperCase();
    facilityCategories[normalizeName(facility)] = String(getCellValue(cells[9]) || "").trim().toUpperCase();
    return { facility, openingTime: normalizeSheetTime(cells[1]), closingTime: normalizeSheetTime(cells[2]), status: status === "ACTIVE" ? "ACTIVE" : "INACTIVE", letterRequired: /^(yes|true)$/i.test(String(getCellValue(cells[5])).trim()), photos: (String(getCellValue(cells[6]) || "").match(/[\w-]{20,}/g) || []).slice(0, MAX_FACILITY_PHOTOS), kk9: (String(getCellValue(cells[7]) || "").trim().toUpperCase().match(/^(ASK|ONLY)$/) || [""])[0], weekly: Math.max(0, Math.floor(Number(getCellValue(cells[8])) || 0)) };
  }).filter(Boolean);
}
function parseClosures(data) {
  // A missing tab makes Google answer with another tab; its rows have no dates here, so they drop out.
  return data.table.rows.map(row => {
    const cells = row.c || [], from = parseSheetDate(cells[1]);
    return { facility: String(getCellValue(cells[0])).trim(), from, to: parseSheetDate(cells[2]) || from, reason: String(getCellValue(cells[3]) || "").trim() };
  }).filter(c => c.facility && c.from && c.to >= c.from);
}
async function loadClosures() {
  if (DEMO_MODE) return;
  // The server checks closed dates too, so bookings stay correct if this fails.
  try { closures = parseClosures(await fetchGviz("Closures")); } catch (error) { console.error("Closed dates could not be loaded", error); }
}
function closuresOf(facility) {
  return closures.filter(c => c.to >= todayKL() && (c.facility.toUpperCase() === "ALL" || normalizeName(c.facility) === normalizeName(facility.facility))).sort((a, b) => a.from.localeCompare(b.from));
}
function closureOn(facility, date) { return facility ? closuresOf(facility).find(c => date >= c.from && date <= c.to) || null : null; }
function renderClosures(id, facility) {
  const list = closuresOf(facility).filter(c => !lastBookableDay() || c.from <= lastBookableDay());
  if (!list.length) { hideMessage(id); return; }
  showMessage(id, "Closed: " + list.map(c => dateLabel(c.from) + (c.to !== c.from ? " – " + dateLabel(c.to) : "") + (c.reason ? " (" + c.reason + ")" : "")).join(", ") + ".", "warning");
}
// Texts that depend on the "one block per day" rule: the page is written for the rule being on.
function applyRuleTexts() {
  document.querySelectorAll("[data-any-times]").forEach(node => {
    if (!node.dataset.oneBlock) node.dataset.oneBlock = node.textContent;
    node.textContent = oneBlockPerDay ? node.dataset.oneBlock : node.dataset.anyTimes;
  });
}
function isBookable(facility) { return Boolean(facility && facility.status === "ACTIVE" && !maintenanceMode && timeToMinutes(facility.openingTime) !== null && timeToMinutes(facility.closingTime) > timeToMinutes(facility.openingTime)); }
async function checkMaintenanceMode() {
  if (DEMO_MODE) return;
  try {
    const data = await fetchGviz("Settings");
    const settings = new Map(data.table.rows.map(row => [String(getCellValue(row.c?.[0])).trim().toLowerCase(), String(getCellValue(row.c?.[1])).trim()]));
    maintenanceMode = ["true", "1", "yes"].includes((settings.get("maintenance_mode") || "").toLowerCase());
    if (maintenanceMode) showMessage("maintenanceBanner", settings.get("maintenance_notice") || "Bookings are paused for maintenance. Please contact JTK for manual bookings.", "warning");
    // Set by managers in the admin dashboard (Settings → Booking rules / System).
    const help = settings.get("help_text") || "";
    if (help) showMessage("helpBanner", help, "info");
    const email = settings.get("contact_email") || "";
    contactEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "";
    showContact();
    const days = parseInt(settings.get("max_days_ahead"), 10);
    maxDaysAhead = days > 0 ? days : 0;
    oneBlockPerDay = !["false", "0", "no"].includes((settings.get("one_block_per_day") || "").toLowerCase());
    applyRuleTexts();
    const blocks = parseInt(settings.get("max_slots_per_booking"), 10);
    maxBlocksPerBooking = blocks > 0 ? blocks : 0;
    // Who can book (Settings → Booking rules): students always, UM staff unless turned off.
    staffBooking = !["false", "0", "no"].includes((settings.get("staff_booking") || "").toLowerCase());
    updateBookingSummary();
    applyDateLimits();
  } catch (error) {
    // Keep the existing system's behavior: public facilities may still be consulted.
    console.error("Maintenance check failed", error);
  }
}
async function initializeApp() {
  $("searchDate").min = todayKL();
  if (DEMO_MODE) $("demoBanner").classList.remove("hidden");
  await Promise.all([checkMaintenanceMode(), loadClosures()]);
  try {
    facilities = DEMO_MODE ? Object.keys(CATALOG).map(facility => ({ facility, openingTime: "08:00", closingTime: "23:00", status: "ACTIVE" })) : parseFacilities(await fetchGviz("Facilities"));
    const order = Object.keys(CATALOG);
    facilities.sort((a, b) => (order.indexOf(normalizeName(a.facility)) + 1 || 999) - (order.indexOf(normalizeName(b.facility)) + 1 || 999));
    renderFacilities();
    fillReportFacilities();
  } catch (error) {
    showMessage("errorMessage", "Failed to load facilities. Please try refreshing the page. " + error.message);
  } finally {
    hideMessage("facilityLoading");
  }
}
function createMedia(facility, index = 0, width = 800) {
  const media = element("div", "facility-media");
  const placeholder = element("div", "photo-placeholder");
  placeholder.append(icon("image", 32), element("span", "", "No photo yet"));
  media.append(placeholder);
  const id = facility.photos?.[index];
  if (id) {
    const sources = photoSources(id, width);
    const image = document.createElement("img");
    image.className = "actual-photo";
    image.alt = `${title(facility)} facility photo ${index + 1}`;
    image.loading = "lazy";
    image.referrerPolicy = "no-referrer";
    image.addEventListener("load", () => placeholder.hidden = true);
    image.addEventListener("error", () => { if (sources.length) image.src = sources.shift(); else image.remove(); });
    image.src = sources.shift();
    media.append(image);
  }
  return media;
}
function facilityCard(facility) {
  const info = facilityInfo(facility.facility);
  const card = element("article", "facility-card" + (isBookable(facility) ? "" : " inactive"));
  card.dataset.category = info.filter;
  const content = element("div", "facility-card-body");
  const category = element("div", "category");
  category.append(icon(info.filter === "sports" ? "category-sports" : "category-hall"), element("span", "", info.category));
  const facts = element("div", "facility-facts"), time = element("span");
  time.append(icon("clock"), document.createTextNode(hours(facility)));
  facts.append(time);
  const actions = element("div", "facility-actions");
  const view = element("button", "button outline");
  view.type = "button"; view.append(icon("eye"), document.createTextNode("View"));
  view.setAttribute("aria-label", `View ${info.title}`); view.addEventListener("click", () => openFacilityDetail(facility));
  const book = element("button", "button ghost", isBookable(facility) ? "Book now" : "Unavailable");
  book.type = "button"; book.disabled = !isBookable(facility);
  book.setAttribute("aria-label", `${book.textContent}: ${info.title}`); book.addEventListener("click", () => openFacility(facility));
  actions.append(view, book); content.append(category, element("h3", "facility-name", info.title), facts, actions);
  card.append(createMedia(facility), content);
  return card;
}
function renderFacilities() {
  const query = $("searchName").value.trim().toLowerCase();
  const matching = facilities.filter(facility => {
    const info = facilityInfo(facility.facility);
    return (currentFilter === "all" || currentFilter === info.filter) && `${info.title} ${facility.facility} ${info.category}`.toLowerCase().includes(query);
  });
  $("facilityGrid").replaceChildren(...matching.map(facilityCard));
  $("emptyFacilities").classList.toggle("hidden", matching.length > 0);
  setText("facilityCount", `${matching.length} ${matching.length === 1 ? "facility" : "facilities"}`);
  document.querySelectorAll("[data-filter]").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.filter === currentFilter)));
}
function setFilter(filter) { currentFilter = filter; $("facilityType").value = filter; renderFacilities(); }
function setNav(name) {
  document.querySelectorAll(".primary-nav a").forEach(link => {
    if (link.dataset.view === name) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
}
function showPage(name, navigation = name, replace = false) {
  const changed = !pages[name].classList.contains("active");
  // Leaving the login page means the person gave up on what they were going to do after logging in.
  if (name !== "login" && pages.login.classList.contains("active")) afterLogin = null;
  Object.entries(pages).forEach(([key, page]) => page.classList.toggle("active", key === name));
  document.body.classList.toggle("booking-flow", ["booking", "details"].includes(name));
  setNav(navigation);
  window.scrollTo({ top: 0, behavior: "instant" });
  const heading = pages[name].querySelector("h1");
  document.title = name === "facility" ? HOME_TITLE : heading.textContent + " | Reserve-Q";
  setAddress({ facility: navigation === "facilities" ? "facilities" : "home", facilityDetail: detailedFacility ? "facility=" + encodeURIComponent(detailedFacility.facility) : "facilities" }[name] || name, replace);
  // Screen readers and keyboards continue at the new page's heading.
  if (changed && appReady) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
  saveDraft(); renderDraftBar();
}
// ---------- Address, Back and Forward ----------
// Every step has its own address, so the browser's Back button goes one step back instead of leaving the site.
const HOME_TITLE = document.title;
let appReady = false, followingAddress = false;
function setAddress(hash, replace = false) {
  if (followingAddress || location.hash === "#" + hash) return;
  const from = location.hash.slice(1);
  if (replace || !appReady) history.replaceState(history.state, "", "#" + hash); else history.pushState({ from }, "", "#" + hash);
}
// Opens the page that belongs to the address: Back, Forward, a shared link or a typed address.
function followAddress() {
  const hash = location.hash.slice(1);
  followingAddress = true;
  try {
    if (hash.startsWith("facility=")) {
      let name = ""; try { name = normalizeName(decodeURIComponent(hash.slice(9))); } catch (e) {}
      const facility = facilities.find(f => normalizeName(f.facility) === name);
      if (facility) openFacilityDetail(facility); else navigate("facilities");
    } else if (hash === "booking") { if (selectedFacility) returnToBooking(); else navigate("facilities"); }
    else if (hash === "details") {
      if (!selectedFacility || !selectedBlocks().length) { if (selectedFacility) returnToBooking(); else navigate("facilities"); }
      else if (signedIn()) showDetailsForm(); else showLogin("details", "Log in to finish your booking. Your selected slots are kept.");
    } else if (hash === "success") { if (lastBookingId) showPage("success", "status"); else navigate("status"); }
    else if (hash === "" || PAGE_NAMES.includes(hash)) navigate(hash || "home");
  } finally { followingAddress = false; }
}
const PAGE_NAMES = ["home", "facilities", "status", "faq", "contact", "report", "approval", "how", "about", "login"];
window.addEventListener("popstate", () => { if (appReady) followAddress(); });
// Back to the dates: times may have been taken, or have passed, in the meantime.
function returnToBooking() {
  showPage("booking", "facilities");
  if (selectedStartDate && selectedEndDate && !dateRangeProblem()) updateDates(false);
}
// The page's own back buttons: the same as the browser's Back when that leads to the dates.
function backToDates() {
  if (history.state && history.state.from === "booking" && location.hash === "#details") history.back(); else returnToBooking();
}
// ---------- Unfinished booking ----------
// Kept in this browser tab only, until it is sent, the person logs out, or the tab is closed.
const DRAFT_KEY = "reserveq_draft", DRAFT_FIELDS = ["purpose", "bookerName", "matricNumber", "phone", "organisation", "kk9Room"];
let restoringDraft = false;
function clearDraft() { try { sessionStorage.removeItem(DRAFT_KEY); } catch (e) {} }
function saveDraft() {
  if (!appReady || restoringDraft) return;
  const held = Object.keys(heldSlots).length ? heldSlots : selectedSlotsByDate;
  if (!selectedFacility || !Object.values(held).some(slots => slots.length)) { clearDraft(); return; }
  const fields = Object.fromEntries(DRAFT_FIELDS.map(id => [id, $(id).value]));
  try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ facility: selectedFacility.facility, start: startDate.value, end: endDate.value, slots: held, fields, kk9: $("kk9Student").checked, email: bookerEmail, nameTyped })); } catch (e) {}
}
// After a page refresh: put the unfinished booking back, then open the step in the address.
async function restoreDraft() {
  let draft = null;
  try { draft = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || "null"); } catch (e) {}
  const facility = draft && facilities.find(f => f.facility === draft.facility);
  if (!facility || !isBookable(facility) || !draft.start || !draft.end || !draft.slots) { clearDraft(); return; }
  const other = draft.email && auth && auth.email !== draft.email;
  restoringDraft = true;
  try {
    resetBooking(facility);
    startDate.value = draft.start; endDate.value = draft.end;
    selectedSlotsByDate = draft.slots;
    if (!other) {
      bookerEmail = draft.email || ""; nameTyped = Boolean(draft.nameTyped);
      DRAFT_FIELDS.forEach(id => { $(id).value = (draft.fields && draft.fields[id]) || ""; });
      $("kk9Student").checked = Boolean(draft.kk9);
    }
    renderBookerType();
    await updateDates(false);
  } finally { restoringDraft = false; }
}
function renderDraftBar() {
  const active = Object.entries(pages).find(([, page]) => page.classList.contains("active")), count = selectedBlocks().length;
  const show = Boolean(selectedFacility && count && active && !["booking", "details", "login", "success"].includes(active[0]));
  $("draftBar").classList.toggle("hidden", !show);
  if (show) setText("draftText", `You have an unfinished booking: ${title(selectedFacility)}, ${dateLabel(selectedBlocks()[0].date)}${count > 1 ? ` and ${count - 1} more` : ""}.`);
}
function discardBooking() {
  selectedFacility = null; selectedStartDate = selectedEndDate = selectedDay = "";
  selectedSlotsByDate = {}; heldSlots = {}; currentBookingsByDate = {};
  ++availabilityRequest;
  clearDraft(); updateBookingSummary(); renderDraftBar();
}
function navigate(target) {
  if (target === "home" || target === "facilities" || target === "how") {
    showPage("facility", target === "facilities" ? "facilities" : "home");
    if (target === "facilities") $("facilities").scrollIntoView({ block: "start" });
    if (target === "how") $("how").scrollIntoView({ block: "start" });
    return;
  }
  if (target === "status") { showPage("status", "status"); loadMyBookings(); return; }
  if (target === "login") { if (signedIn()) navigate("status"); else showLogin(selectedFacility && selectedBlocks().length ? "details" : null); return; }
  if (target === "about") { location.assign("about.html"); return; }
  showPage("faq", "faq");
  if (["contact", "report", "approval"].includes(target)) setAddress(target, true);
  if (target === "approval" || target === "contact") { faqFilter = "all"; $("faqSearch").value = ""; renderFaq(); }
  if (target === "approval") { $("approval").open = true; $("approval").scrollIntoView({ block: "start" }); }
  if (target === "contact") $("contact").scrollIntoView({ block: "center", behavior: "instant" });
  if (target === "report") $("report").scrollIntoView({ block: "start", behavior: "instant" });
}
function isPast(date, start) { return date < todayKL() || (date === todayKL() && start < currentMinuteKL()); }
function slotState(bookings, start, end) {
  const overlapping = bookings.filter(booking => start < timeToMinutes(booking.end) && end > timeToMinutes(booking.start));
  if (overlapping.some(booking => booking.status === "APPROVED")) return "booked";
  if (overlapping.some(booking => booking.status === "PENDING")) return "pending";
  return "available";
}
function parseBookingsForRange(data, facilityName, start, end) {
  const map = Object.fromEntries(rangeDates(start, end).map(day => [day, []]));
  for (const row of data.table.rows) {
    const cells = row.c || [];
    if (normalizeName(getCellValue(cells[0])) !== normalizeName(facilityName)) continue;
    const date = parseSheetDate(cells[1]), startTime = normalizeSheetTime(cells[2]), endTime = normalizeSheetTime(cells[3]);
    const status = String(getCellValue(cells[4])).trim().toUpperCase();
    if (map[date] && timeToMinutes(startTime) !== null && timeToMinutes(endTime) !== null && ["PENDING", "APPROVED"].includes(status)) map[date].push({ start: startTime, end: endTime, status });
  }
  return map;
}
async function fetchBookings(facility, start, end) {
  if (DEMO_MODE) return Object.fromEntries(rangeDates(start, end).map(day => [day, [
    { start: "09:00", end: "10:00", status: "APPROVED" }, { start: "11:00", end: "12:00", status: "PENDING" }, { start: "16:30", end: "17:30", status: "APPROVED" }, { start: "18:00", end: "19:00", status: "PENDING" }
  ]]));
  const [data] = await Promise.all([fetchGviz("Bookings"), loadClosures()]);
  return parseBookingsForRange(data, facility.facility, start, end);
}
function makeSlots(facility, date, bookings, interactive) {
  const closed = closureOn(facility, date);
  if (closed) return element("p", "message warning closed-day", `${title(facility)} is closed on ${dateLabel(date)}${closed.reason ? ": " + closed.reason : ""}. Please choose another day.`);
  const grid = element("div", "availability-grid");
  const open = timeToMinutes(facility.openingTime), close = timeToMinutes(facility.closingTime);
  if (open === null || close === null || close <= open) { grid.append(element("p", "muted", "Operating hours are unavailable.")); return grid; }
  for (let start = open; start + SLOT_INTERVAL <= close; start += SLOT_INTERVAL) {
    const end = start + SLOT_INTERVAL, first = timeString(start), last = timeString(end);
    const state = slotState(bookings || [], start, end);
    const selected = (selectedSlotsByDate[date] || []).some(slot => slot.start === first);
    const past = state !== "booked" && isPast(date, start);
    const display = past ? "past" : state;
    const mine = state === "pending" && myPendingAt(facility, date, start, end);
    const chip = element(interactive ? "button" : "span", "slot " + display + (interactive && selected ? " selected" : ""), `${first} - ${last}`);
    if (interactive) {
      chip.type = "button";
      // Only approved bookings block a time; a pending request can still be requested by others.
      chip.disabled = state === "booked" || past || !isBookable(facility);
      chip.setAttribute("aria-pressed", String(selected));
      chip.setAttribute("aria-label", `${dateLabel(date)}, ${first} to ${last}, ${display === "past" ? "elapsed" : mine ? "requested by you" : state === "pending" ? "requested by someone else, still open" : state}`);
      chip.addEventListener("click", () => toggleSlot(date, first, last, chip));
    } else chip.title = display === "past" ? "Elapsed" : state[0].toUpperCase() + state.slice(1);
    grid.append(chip);
  }
  return grid;
}
// Is this pending time the visitor's own request?
function myPendingAt(facility, date, start, end) {
  return signedIn() && myBookings.some(b => b.status === "PENDING" && normalizeName(b.facility) === normalizeName(facility.facility) &&
    b.slots.some(s => s.date === date && start < timeToMinutes(s.endTime) && end > timeToMinutes(s.startTime)));
}
function renderDayTabs(dates, activeDate, onSelect, showCounts = false) {
  const tabs = element("div", "day-tabs"); tabs.setAttribute("role", "group"); tabs.setAttribute("aria-label", "Booking dates");
  for (const date of dates) {
    const button = element("button", "", dateLabel(date));
    button.type = "button"; button.setAttribute("aria-pressed", String(date === activeDate));
    if (showCounts && selectedSlotsByDate[date]?.length) button.append(element("small", "", `(${selectedSlotsByDate[date].length})`));
    if (closureOn(showCounts ? selectedFacility : detailedFacility, date)) button.append(element("small", "", "Closed"));
    button.addEventListener("click", () => onSelect(date)); tabs.append(button);
  }
  return tabs;
}
async function openFacilityDetail(facility) {
  detailedFacility = facility;
  const request = ++detailRequest;
  setText("facilityDetailTitle", title(facility)); setText("detailCategory", facilityInfo(facility.facility).category);
  setText("detailStatus", isBookable(facility) ? "Open for requests" : "Unavailable");
  $("detailStatus").className = "pill " + (isBookable(facility) ? "success" : "pending");
  setText("detailHours", hours(facility)); setText("detailSideHours", hours(facility)); setText("detailSideName", title(facility));
  const photoCount = Math.max(1, facility.photos?.length || 0);
  $("detailGallery").classList.toggle("single-photo", photoCount === 1);
  $("detailGallery").dataset.count = photoCount;
  renderClosures("detailClosures", facility);
  $("detailLetter").classList.toggle("hidden", !facility.letterRequired);
  $("detailKk9").classList.toggle("hidden", facility.kk9 !== "ONLY");
  setText("detailWeekly", facility.weekly ? `Students: ${timesLabel(facility.weekly)} a week` : ""); $("detailWeekly").classList.toggle("hidden", !facility.weekly);
  $("detailGallery").replaceChildren(...Array.from({ length: photoCount }, (_, i) => createMedia(facility, i, i ? 800 : 1600)));
  $("detailBookButton").disabled = !isBookable(facility); $("viewFullCalendar").disabled = !isBookable(facility);
  $("relatedGrid").replaceChildren(...facilities.filter(f => f !== facility).slice(0, 3).map(facilityCard));
  $("previewDays").replaceChildren(); $("previewAvailability").replaceChildren(element("p", "message loading", "Loading availability…"));
  showPage("facilityDetail", "facilities");
  const dates = rangeDates(todayKL(), dateISO(addDay(parseDateOnly(todayKL()), 2)));
  try {
    const bookings = await fetchBookings(facility, dates[0], dates.at(-1));
    if (request !== detailRequest) return;
    function renderPreview(date) {
      const tabs = renderDayTabs(dates, date, renderPreview);
      $("previewDays").replaceChildren(...Array.from(tabs.children));
      $("previewAvailability").replaceChildren(makeSlots(facility, date, bookings[date], false));
    }
    renderClosures("detailClosures", facility);
    renderPreview(dates[0]);
  } catch (error) {
    if (request === detailRequest) $("previewAvailability").replaceChildren(element("p", "message error", "Failed to load availability. Please try again."));
  }
}
function openFacility(facility) {
  if (!isBookable(facility)) return;
  // The same facility again: carry on with the unfinished booking.
  if (selectedFacility && selectedFacility.facility === facility.facility && selectedBlocks().length) { returnToBooking(); return; }
  resetBooking(facility);
  showPage("booking", "facilities");
  // After a page refresh the login is remembered, but not yet the details and past bookings.
  if (signedIn() && !myBookingsLoaded) loadProfile().then(data => { if (data && pages.details.classList.contains("active")) fillFromAccount(); });
  const preferred = $("searchDate").value;
  if (preferred && preferred >= todayKL()) { startDate.value = endDate.value = preferred; updateDates(true); }
}
function resetBooking(facility) {
  selectedFacility = facility; wholeDayNote = { date: "", text: "" }; nameTyped = false;
  ++availabilityRequest;
  selectedStartDate = selectedEndDate = selectedDay = "";
  selectedSlotsByDate = {}; heldSlots = {}; currentBookingsByDate = {};
  setDateError(""); hideMessage("selectionNotice");
  startDate.min = endDate.min = todayKL(); startDate.value = endDate.value = "";
  setText("selectedFacilityName", title(facility)); setText("selectedFacilityHours", hours(facility));
  renderClosures("bookingClosures", facility);
  $("availabilityContainer").replaceChildren(element("p", "empty muted", "Choose a date to load available time slots."));
  bookingForm.reset(); renderBookerType(); renderLetter(); hideMessage("submissionMessage"); validateEmail(); validateMatric(); validatePhone();
  updateBookingSummary();
}
function setDateError(text) {
  if (text) showMessage("dateError", text); else hideMessage("dateError");
  startDate.setAttribute("aria-invalid", String(Boolean(text))); endDate.setAttribute("aria-invalid", String(Boolean(text)));
}
function dateRangeProblem() {
  if (!selectedStartDate || !selectedEndDate) return "";
  if (selectedStartDate < todayKL()) return "Choose today or a future date.";
  if (selectedEndDate < selectedStartDate) return "The end date is before the start date. Choose an end date on or after the start date.";
  const lastDay = lastBookableDay();
  if (lastDay && selectedEndDate > lastDay) return `Bookings can be made up to ${maxDaysAhead} days ahead (until ${dateLabel(lastDay, true)}). Choose an earlier date.`;
  return "";
}
// After the dates change: keep every selected time that is still possible, and say which were removed.
function restoreSelection() {
  const removed = {};
  for (const [date, slots] of Object.entries(heldSlots)) {
    const free = currentBookingsByDate[date] ? freeSlotsOn(date) : [];
    const keep = slots.filter(s => free.includes(timeToMinutes(s.start))), gone = slots.filter(s => !keep.includes(s));
    if (keep.length) selectedSlotsByDate[date] = keep;
    if (gone.length) removed[date] = gone;
  }
  heldSlots = {};
  const lost = selectedBlocks(removed);
  if (lost.length) showMessage("selectionNotice", "Removed from your selection (outside the new dates, or no longer free): " + lost.map(b => `${dateLabel(b.date)} ${b.startTime}–${b.endTime}`).join(", ") + ".", "warning");
}
async function updateDates(startChanged) {
  const request = ++availabilityRequest;
  const wasOneDay = selectedStartDate === selectedEndDate, oldDates = selectedStartDate + selectedEndDate, oldDay = selectedDay;
  if (Object.values(selectedSlotsByDate).some(slots => slots.length)) heldSlots = selectedSlotsByDate;
  selectedStartDate = startDate.value;
  // A new start date also moves the end date, unless that would drop selected days or shorten a chosen range.
  if (startChanged && selectedStartDate && (!endDate.value || endDate.value < selectedStartDate || (wasOneDay && !Object.keys(heldSlots).length))) endDate.value = selectedStartDate;
  selectedEndDate = endDate.value;
  // Setting min again, even to the same date, wipes a date that is being typed.
  const earliest = selectedStartDate || todayKL();
  if (endDate.min !== earliest) endDate.min = earliest;
  if (oldDates !== selectedStartDate + selectedEndDate) wholeDayNote = { date: "", text: "" };
  selectedSlotsByDate = {}; currentBookingsByDate = {}; selectedDay = "";
  hideMessage("selectionNotice");
  const problem = dateRangeProblem();
  setDateError(problem);
  updateBookingSummary();
  if (!selectedStartDate || !selectedEndDate || problem) {
    $("availabilityContainer").replaceChildren(element("p", "empty muted", "Choose a valid start and end date to see the time slots.")); return;
  }
  $("availabilityContainer").replaceChildren(element("p", "message loading", "Loading availability…"));
  try {
    const bookings = await fetchBookings(selectedFacility, selectedStartDate, selectedEndDate);
    if (request !== availabilityRequest) return;
    renderClosures("bookingClosures", selectedFacility);
    currentBookingsByDate = bookings; restoreSelection();
    selectedDay = oldDates === selectedStartDate + selectedEndDate && oldDay ? oldDay : Object.keys(selectedSlotsByDate).sort()[0] || selectedStartDate;
    renderAvailabilityMatrix(); updateBookingSummary();
  } catch (error) {
    if (request === availabilityRequest) $("availabilityContainer").replaceChildren(element("p", "message error", "Failed to load availability. Change the date or try again."));
  }
}
function renderAvailabilityMatrix() {
  const dates = rangeDates(selectedStartDate, selectedEndDate);
  if (!dates.length) return;
  const container = $("availabilityContainer");
  const tabs = renderDayTabs(dates, selectedDay, day => { selectedDay = day; renderAvailabilityMatrix(); }, true);
  const dayBox = element("div", "day-availability-box");
  if (!closureOn(selectedFacility, selectedDay)) dayBox.append(makeDayTools(selectedDay));
  dayBox.append(makeSlots(selectedFacility, selectedDay, currentBookingsByDate[selectedDay], true));
  container.replaceChildren(tabs, dayBox);
}
// ---------- "Whole day" button ----------
// Selects every free slot on the day being viewed. With the one-block-per-day rule, a day that
// already has a booking in the middle gets its longest free stretch instead, and says what is taken.
let wholeDayNote = { date: "", text: "" };
function freeSlotsOn(date) {
  const facility = selectedFacility, bookings = currentBookingsByDate[date] || [];
  const open = timeToMinutes(facility.openingTime), close = timeToMinutes(facility.closingTime);
  const free = [];
  if (open === null || close === null || closureOn(facility, date)) return free;
  for (let start = open; start + SLOT_INTERVAL <= close; start += SLOT_INTERVAL) {
    if (slotState(bookings, start, start + SLOT_INTERVAL) !== "booked" && !isPast(date, start)) free.push(start);
  }
  return free;
}
function freeRuns(free) {
  const runs = [];
  for (const start of free) {
    const run = runs[runs.length - 1];
    if (run && run[run.length - 1] + SLOT_INTERVAL === start) run.push(start); else runs.push([start]);
  }
  return runs;
}
function makeDayTools(date) {
  const tools = element("div", "day-tools");
  const free = isBookable(selectedFacility) ? freeSlotsOn(date) : [];
  const chosen = (selectedSlotsByDate[date] || []).length;
  const pick = wholeDayPick(free), mine = selectedSlotsByDate[date] || [];
  const allChosen = pick.length > 0 && mine.length === pick.length && pick.every(start => mine.some(s => s.start === timeString(start)));
  const button = element("button", "button outline day-tools-button", allChosen ? "Clear this day" : "Whole day");
  button.type = "button";
  button.disabled = !free.length && !chosen;
  button.setAttribute("aria-label", (allChosen ? "Clear all selected times on " : "Select the whole day on ") + dateLabel(date));
  button.addEventListener("click", () => (allChosen ? clearDay(date) : selectWholeDay(date)));
  const note = element("p", "small muted day-tools-note",
    wholeDayNote.date === date && wholeDayNote.text ? wholeDayNote.text
      : free.length ? "Tip: \"Whole day\" selects every free time on " + dateLabel(date) + "." : "No free times left on " + dateLabel(date) + ".");
  note.setAttribute("aria-live", "polite");
  const refresh = element("button", "button ghost day-tools-button", "Refresh times"); refresh.type = "button";
  refresh.addEventListener("click", () => updateDates(false));
  const buttons = element("div", "day-tools-buttons"); buttons.append(refresh, button);
  tools.append(note, buttons);
  return tools;
}
// What "Whole day" selects: every free slot, or the longest free stretch under the one-block rule.
function wholeDayPick(free) {
  const runs = freeRuns(free);
  return runs.length > 1 && oneBlockPerDay ? runs.reduce((best, run) => (run.length > best.length ? run : best)) : free;
}
function selectWholeDay(date) {
  const free = freeSlotsOn(date);
  if (!free.length) return;
  const runs = freeRuns(free);
  const pick = wholeDayPick(free);
  let text;
  const range = run => timeString(run[0]) + "–" + timeString(run[run.length - 1] + SLOT_INTERVAL);
  if (runs.length > 1 && oneBlockPerDay) {
    text = "Selected " + range(pick) + ", the longest free stretch. Other times on this day are already booked or have passed, and each day must be one continuous block.";
  } else if (runs.length > 1) {
    text = "Selected all free times: " + runs.map(range).join(", ") + ".";
  } else {
    text = "Selected the whole day: " + range(pick) + ".";
  }
  selectedSlotsByDate[date] = pick.map(start => ({ start: timeString(start), end: timeString(start + SLOT_INTERVAL) }));
  wholeDayNote = { date, text };
  renderAvailabilityMatrix();
  updateBookingSummary();
}
function clearDay(date) {
  delete selectedSlotsByDate[date];
  wholeDayNote = { date, text: "Cleared " + dateLabel(date) + "." };
  renderAvailabilityMatrix();
  updateBookingSummary();
}
function toggleSlot(date, start, end, chip) {
  const slots = selectedSlotsByDate[date] ||= [];
  const index = slots.findIndex(slot => slot.start === start);
  if (index >= 0) slots.splice(index, 1); else slots.push({ start, end });
  const selected = index < 0;
  chip.classList.toggle("selected", selected); chip.setAttribute("aria-pressed", String(selected));
  const tabs = $("availabilityContainer").querySelector(".day-tabs");
  if (tabs) tabs.replaceWith(renderDayTabs(rangeDates(selectedStartDate, selectedEndDate), selectedDay, day => { selectedDay = day; renderAvailabilityMatrix(); }, true));
  const tools = $("availabilityContainer").querySelector(".day-tools");
  if (tools) { wholeDayNote = { date: "", text: "" }; tools.replaceWith(makeDayTools(date)); }
  updateBookingSummary();
}
function selectedBlocks(byDate = selectedSlotsByDate) {
  const blocks = [];
  for (const date of Object.keys(byDate).sort()) {
    const slots = [...byDate[date]].sort((a,b) => timeToMinutes(a.start) - timeToMinutes(b.start));
    if (!slots.length) continue;
    let block = { date, startTime: slots[0].start, endTime: slots[0].end };
    for (const slot of slots.slice(1)) {
      if (slot.start === block.endTime) block.endTime = slot.end;
      else { blocks.push(block); block = { date, startTime: slot.start, endTime: slot.end }; }
    }
    blocks.push(block);
  }
  return blocks;
}
function durationLabel(minutes) {
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return [h ? `${h} ${h === 1 ? "hour" : "hours"}` : "", m || !h ? `${m} min` : ""].filter(Boolean).join(" ");
}
// Why this selection cannot be booked yet ("" = fine). The server makes the same checks.
function selectionProblem(blocks) {
  if (myBlocked) return myBlocked;
  const gapDays = oneBlockPerDay ? [...new Set(blocks.map(b => b.date).filter((d, i, all) => all.indexOf(d) !== i))] : [];
  if (gapDays.length) return "Each day must be one continuous block of time. Remove the gaps on " + gapDays.map(d => dateLabel(d)).join(", ") + ", or book the other times separately.";
  if (maxBlocksPerBooking && blocks.length > maxBlocksPerBooking) {
    return `You have selected ${blocks.length} separate ${oneBlockPerDay ? "days" : "times"}, but one booking can have at most ${maxBlocksPerBooking}. Remove some, or book the others separately.`;
  }
  return sameSessionProblem(blocks);
}
// One booking per session: the same person can't hold or ask for two bookings that overlap in time.
// The server makes the same check for everyone, also for the same matric number.
function sameSessionProblem(blocks) {
  if (!signedIn()) return "";
  for (const b of myBookings) {
    if (b.status !== "PENDING" && b.status !== "APPROVED") continue;
    const slot = b.slots.find(s => blocks.some(x => x.date === s.date && x.startTime < s.endTime && x.endTime > s.startTime));
    if (slot) return `You already have a booking for this session: ${facilityInfo(b.facility).title}, ${dateLabel(slot.date)}, ${slot.startTime} - ${slot.endTime} (${b.status.toLowerCase()}). Each person can make only one booking per session. Choose another time, or cancel that booking in My bookings first.`;
  }
  return "";
}
// Weekly limit per student at some facilities (Monday to Sunday). The server makes the same check,
// and also counts bookings made with the same matric number under another email.
function timesLabel(n) { return n + (n === 1 ? " time" : " times"); }
function weekStart(date) { const d = parseDateOnly(date); return dateISO(addDay(d, -((d.getDay() + 6) % 7))); }
function countPerWeek(blocks) {
  const weeks = {}, ends = {};
  [...blocks].sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime)).forEach(b => {
    if (ends[b.date] !== b.startTime) weeks[weekStart(b.date)] = (weeks[weekStart(b.date)] || 0) + 1;
    ends[b.date] = b.endTime;
  });
  return weeks;
}
function renderWeekly() {
  const limit = selectedFacility && selectedFacility.weekly || 0, wanted = limit ? countPerWeek(selectedBlocks()) : {}, used = {};
  if (limit && signedIn()) myBookings.filter(b => (b.status === "PENDING" || b.status === "APPROVED") && normalizeName(b.facility) === normalizeName(selectedFacility.facility))
    .forEach(b => Object.entries(countPerWeek(b.slots)).forEach(([week, n]) => { used[week] = (used[week] || 0) + n; }));
  const span = week => dateLabel(week) + " – " + dateLabel(dateISO(addDay(parseDateOnly(week), 6)));
  const weeks = Object.keys(wanted).sort(), over = weeks.filter(week => (used[week] || 0) + wanted[week] > limit);
  let text = `Each student can book this facility ${timesLabel(limit)} a week (Monday to Sunday). Each day counts as one time.`;
  if (over.length) text += over.map(week => ` In the week ${span(week)} you ${used[week] ? "already have " + used[week] + " and " : ""}picked ${timesLabel(wanted[week])}.`).join("") + " Choose fewer days or another week, or a student request will not be accepted.";
  else text += weeks.filter(week => used[week]).map(week => ` You already have ${used[week]} in the week ${span(week)}.`).join("");
  ["weeklyNote", "weeklyNotice"].forEach(id => {
    if (!limit || (id === "weeklyNotice" && (bookerType !== "STUDENT" || !over.length))) hideMessage(id);
    else showMessage(id, text, over.length ? "warning" : "info");
  });
}
function updateBookingSummary() {
  const blocks = selectedBlocks(), count = Object.values(selectedSlotsByDate).reduce((total, slots) => total + slots.length, 0);
  setText("summaryFacility", selectedFacility ? title(selectedFacility) : "—");
  setText("summaryDates", dateRangeProblem() ? "Choose valid dates" : selectedStartDate && selectedEndDate ? selectedStartDate === selectedEndDate ? dateLabel(selectedStartDate, true) : `${dateLabel(selectedStartDate)} – ${dateLabel(selectedEndDate, true)}` : "Choose your dates");
  $("summarySlots").replaceChildren(...(blocks.length ? blocks.map(slot => element("li", "", `${dateLabel(slot.date)} · ${slot.startTime} - ${slot.endTime}`)) : [element("li", "muted", "No slots selected")]));
  setText("summaryCount", count ? `${count} ${count === 1 ? "slot" : "slots"} selected` : "Total"); setText("summaryHours", durationLabel(count * SLOT_INTERVAL));
  const problem = selectionProblem(blocks), rule = $("summaryRule");
  rule.textContent = problem; rule.classList.toggle("hidden", !problem);
  renderWeekly();
  saveDraft(); renderDraftBar();
  $("continueButton").disabled = !count || !isBookable(selectedFacility) || Boolean(problem);
  const sharedDays = Object.keys(selectedSlotsByDate).filter(d => (selectedSlotsByDate[d] || []).some(s =>
    slotState(currentBookingsByDate[d] || [], timeToMinutes(s.start), timeToMinutes(s.end)) === "pending" && !myPendingAt(selectedFacility, d, timeToMinutes(s.start), timeToMinutes(s.end))));
  const shared = $("summaryShared");
  if (shared) {
    shared.textContent = sharedDays.length ? "Someone else has also requested some of these times (" + sharedDays.map(d => dateLabel(d)).join(", ") + "). You can still send your request; JTK will approve one." : "";
    shared.classList.toggle("hidden", !sharedDays.length);
  }
}
function showDetailsForm() {
  const blocks = selectedBlocks();
  if (!blocks.length || !isBookable(selectedFacility)) return;
  if (selectionProblem(blocks)) { updateBookingSummary(); showPage("booking", "facilities", pages.login.classList.contains("active")); return; }
  // A time can pass while the page is open.
  if (Object.entries(selectedSlotsByDate).some(([date, slots]) => slots.some(s => isPast(date, timeToMinutes(s.start))))) { returnToBooking(); return; }
  const minutes = Object.values(selectedSlotsByDate).reduce((total, slots) => total + slots.length * SLOT_INTERVAL, 0);
  setText("detailsFacility", title(selectedFacility)); setText("detailsHours", durationLabel(minutes));
  $("detailsSlots").replaceChildren(...blocks.map(slot => element("li", "", `${dateLabel(slot.date)} · ${slot.startTime} - ${slot.endTime}`)));
  fillFromAccount();
  showPage("details", "facilities", pages.login.classList.contains("active"));
}
function validateEmail() {
  const input = $("email"), value = input.value.trim(), valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
  input.setCustomValidity(value && !valid ? "Please enter a valid email address." : "");
  input.setAttribute("aria-invalid", String(Boolean(value && !valid)));
  $("emailError").classList.toggle("hidden", !value || valid);
  return valid;
}
// Student or UM staff, decided by the email they log in with. The form asks each for different details.
// Keep the patterns in step with validateBookerDetails_ in the Apps Script.
const BOOKER_TYPES = {
  STUDENT: { idLabel: "Matric Number", idHint: "e.g. 24001958", idError: "Please enter a valid matric number, for example 24001958.", pattern: /^[A-Za-z]{0,3}\d{5,12}(\/\d{1,2})?$/, nameNote: "As it appears on your matric card", orgLabel: "Organisation / Bureau", orgHint: "Enter your club, bureau or organisation" },
  STAFF: { idLabel: "Staff ID", idHint: "As shown on your UM staff card", idError: "Please enter a valid staff ID, as shown on your UM staff card.", pattern: /^(?=.*\d)[A-Za-z0-9][A-Za-z0-9\/-]{2,19}$/, nameNote: "As it appears on your staff card", orgLabel: "Department", orgHint: "Enter your faculty, department or office" }
};
// Only these emails can log in. Keep in step with CONFIG.BOOKER_DOMAINS in the Apps Script, which checks it again.
const BOOKER_DOMAINS = { "siswa.um.edu.my": "STUDENT", "um.edu.my": "STAFF" };
function emailType(email) { const domain = String(email || "").toLowerCase().split("@")[1]; return Object.hasOwn(BOOKER_DOMAINS, domain) ? BOOKER_DOMAINS[domain] : ""; }
let staffBooking = true;
let bookerType = "STUDENT";
// Why this person can't book the chosen facility, or "".
function bookerTypeProblem() {
  if (bookerType !== "STAFF") return "";
  if (selectedFacility && selectedFacility.kk9 === "ONLY") return "This facility is for KK9 students only, so it can't be booked with a UM staff account.";
  return staffBooking ? "" : "Bookings by UM staff are not open at the moment.";
}
// "KK9 student" tick and room number: only for students, at facilities that ask for it.
// Keep the pattern in step with readKk9Room_ in the Apps Script.
const KK9_ROOM_PATTERN = /^(?=.*\d)[A-Z0-9][A-Z0-9 .\/-]{0,14}$/i;
function kk9Asked() { return bookerType === "STUDENT" && Boolean(selectedFacility && selectedFacility.kk9); }
function renderKk9() {
  const asked = kk9Asked(), only = asked && selectedFacility.kk9 === "ONLY", ticked = asked && $("kk9Student").checked;
  $("kk9Group").classList.toggle("hidden", !asked);
  $("kk9Student").required = only;
  setText("kk9Note", only ? "Tick this and enter your room number to book." : "Tick this if you live in KK9. Leave it empty if you don't.");
  $("kk9RoomGroup").classList.toggle("hidden", !ticked);
  $("kk9Room").required = ticked;
  validateKk9Room();
}
function validateKk9Room() {
  const input = $("kk9Room"), value = input.value.trim(), valid = !value || !kk9Asked() || !$("kk9Student").checked || KK9_ROOM_PATTERN.test(value);
  input.setCustomValidity(valid ? "" : $("kk9RoomError").textContent);
  input.setAttribute("aria-invalid", String(!valid));
  $("kk9RoomError").classList.toggle("hidden", valid);
}
function renderBookerType() {
  if (auth) bookerType = emailType(auth.email) || "STUDENT";
  const info = BOOKER_TYPES[bookerType], problem = bookerTypeProblem();
  if (problem) showMessage("bookerTypeNotice", problem, "warning"); else hideMessage("bookerTypeNotice");
  setText("bookerNameNote", info.nameNote); setText("organisationLabel", info.orgLabel); $("organisation").placeholder = info.orgHint;
  setText("matricLabel", info.idLabel); $("matricNumber").placeholder = info.idHint; setText("matricError", info.idError);
  validateMatric();
  renderKk9();
  renderWeekly();
}
// Digits as on the matric card (e.g. 24001958), or the older style with letters or a slash (e.g. U2102345/1).
// Keep in step with validateBookerDetails_ in the Apps Script.
function validateMatric() {
  const info = BOOKER_TYPES[bookerType];
  const input = $("matricNumber"), value = input.value.trim(), valid = !value || info.pattern.test(value);
  input.setCustomValidity(valid ? "" : info.idError);
  input.setAttribute("aria-invalid", String(!valid));
  $("matricError").classList.toggle("hidden", valid);
  return valid;
}
// One tidy format: 012-345 6789, 011-1234 5678, 03-7967 3502, or +6591234567 for other countries.
// Returns "" when it is not a phone number. Keep in step with formatPhone_ in the Apps Script.
function formatPhone(value) {
  let s = String(value || "").replace(/[\s\-().]/g, "").replace(/^00/, "+");
  if (/^\+60/.test(s)) s = "0" + s.slice(3).replace(/^0/, "");
  else if (/^60[1-9]\d{7,9}$/.test(s)) s = "0" + s.slice(2);
  else if (/^1\d{8,9}$/.test(s)) s = "0" + s; // the 0 at the front was left out
  if (/^\+[1-9]\d{7,14}$/.test(s)) return s;
  let m = s.match(/^(01[02-9])(\d{3})(\d{4})$/) || s.match(/^(01[15])(\d{4})(\d{4})$/) // mobile
    || s.match(/^(03)(\d{4})(\d{4})$/) || s.match(/^(0[4-79])(\d{3})(\d{4})$/) || s.match(/^(08[2-9])(\d{3})(\d{3})$/); // landline
  return m ? m[1] + "-" + m[2] + " " + m[3] : "";
}
function validatePhone() {
  const input = $("phone"), value = input.value.trim(), tidy = formatPhone(value), valid = !value || Boolean(tidy);
  if (tidy) input.value = tidy;
  input.setCustomValidity(valid ? "" : $("phoneError").textContent);
  input.setAttribute("aria-invalid", String(!valid));
  $("phoneError").classList.toggle("hidden", valid);
  return valid;
}
// Adds the dash and space while a Malaysian number is typed. Leaves deleting and mid-number edits alone.
function typePhone(event) {
  const input = $("phone");
  const clean = input.value.replace(/[^\d+\-() .]/g, "");
  if (clean !== input.value) input.value = clean;
  const deleting = /^delete/.test(event.inputType || ""), atEnd = input.selectionStart === input.value.length;
  if (!deleting && atEnd && /^0[1-9]/.test(clean)) {
    const digits = clean.replace(/\D/g, ""), area = /^0[18]/.test(digits) ? 3 : 2;
    const middle = /^(011|015|03)/.test(digits) ? 4 : 3;
    const parts = [digits.slice(area, area + middle), digits.slice(area + middle)];
    if (digits.length > area) input.value = digits.slice(0, area) + "-" + parts[0] + (parts[1] ? " " + parts[1] : "");
  }
  if (input.getAttribute("aria-invalid") === "true") validatePhone();
}
// Application letter: a PDF smaller than 5 MB; needed only where the facility asks for one.
// Keep the limit in step with MAX_LETTER_BYTES_ in the Apps Script.
const MAX_LETTER_BYTES = 5 * 1024 * 1024;
function setLetterError(text) {
  $("letterFile").setCustomValidity(text); $("letterFile").setAttribute("aria-invalid", String(Boolean(text)));
  setText("letterError", text); $("letterError").classList.toggle("hidden", !text);
}
function clearEnglishMessage(field) {
  if (field.dataset.englishMessage) { delete field.dataset.englishMessage; field.setCustomValidity(""); }
}
function renderLetter() {
  const required = Boolean(selectedFacility && selectedFacility.letterRequired);
  $("letterFile").required = required;
  setText("letterNeed", required ? "Required for this facility" : "Optional");
  $("letterNeed").classList.toggle("required", required);
  setText("letterName", $("letterFile").files.length ? $("letterFile").files[0].name : "No file chosen");
  $("letterRemove").classList.toggle("hidden", !$("letterFile").files.length);
  if (!$("letterFile").files.length) setLetterError("");
}
async function checkLetter() {
  const file = $("letterFile").files[0];
  renderLetter();
  if (!file) return true;
  let problem = "";
  if (file.size >= MAX_LETTER_BYTES) problem = `This file is ${(file.size / 1048576).toFixed(1)} MB. The letter must be smaller than 5 MB.`;
  else {
    try { if (!(await file.slice(0, 1024).text()).includes("%PDF-")) problem = "The letter must be a PDF file."; }
    catch (e) { problem = "The letter could not be read. Please choose it again."; }
  }
  if (file !== $("letterFile").files[0]) return false;
  setLetterError(problem);
  return !problem;
}
function readLetterData(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(new Error("The letter could not be read. Please choose it again."));
    reader.readAsDataURL(file);
  });
}
async function submitBooking(event) {
  event.preventDefault();
  if (!signedIn()) { showLogin("details", "Your login has expired. Log in again to submit. Your details are kept."); return; }
  if (submitting) return;
  // Only spaces is not an answer.
  ["purpose", "bookerName", "matricNumber", "organisation", "kk9Room"].forEach(id => { $(id).value = $(id).value.trim(); });
  validateMatric();
  validatePhone();
  validateKk9Room();
  await checkLetter();
  if (submitting || !validateEmail() || !bookingForm.reportValidity()) return;
  const notAllowed = bookerTypeProblem() || sameSessionProblem(selectedBlocks());
  if (notAllowed) { showMessage("submissionMessage", notAllowed); return; }
  const dateSlots = selectedBlocks();
  if (!dateSlots.length || !isBookable(selectedFacility)) { showMessage("submissionMessage", "Your selection is no longer available. Choose your date and time again."); return; }
  const payload = { action: "submitBooking", dateSlots, facility: selectedFacility.facility, purpose: $("purpose").value.trim(), bookerType, bookerName: $("bookerName").value.trim(), matricNumber: $("matricNumber").value.trim(), email: $("email").value.trim(), phone: $("phone").value.trim(), organisation: $("organisation").value.trim(), idToken: auth.credential };
  if (kk9Asked() && $("kk9Student").checked) { payload.kk9Student = true; payload.kk9Room = $("kk9Room").value.trim(); }
  if (["purpose", "bookerName", "matricNumber", "email", "phone", "organisation"].some(key => !payload[key])) { showMessage("submissionMessage", "Complete all required fields before submitting."); return; }
  const sentAt = Date.now();
  submitting = true; $("submitButton").disabled = true; setText("submitButton", "Submitting booking…"); showMessage("submissionMessage", "Sending your booking. This can take up to 20 seconds. Please keep this page open.", "info");
  try {
    const letter = $("letterFile").files[0];
    if (letter) payload.letter = { name: letter.name, data: await readLetterData(letter) };
    let result;
    try {
      const response = await fetch(APPS_SCRIPT_URL, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(90000) });
      result = await response.json();
    } catch (e) { result = await findSentBooking(payload, sentAt); } // no answer: the booking may still have been saved
    if (!result || !result.success) {
      const message = (result && result.message) || "Failed to submit booking.";
      if (/please sign in (again|with google)/i.test(message)) { signOut(false); showLogin("details", "Your login has expired. Log in again to submit. Your details are kept."); return; }
      throw new Error(message);
    }
    myBookingsLoaded = false; discardBooking();
    loadProfile(); // the number of active bookings has changed
    lastBookingId = result.bookingId;
    setText("confBookingId", result.bookingId);
    setText("confFacility", facilityInfo(result.facility || payload.facility).title);
    setText("confName", result.bookerName || payload.bookerName); setText("confEmail", result.email || payload.email);
    setText("confOrg", result.organisation || payload.organisation); setText("confPurpose", payload.purpose); setText("confLetter", letter ? letter.name : "None");
    setText("confRoom", payload.kk9Room || ""); $("confRoomRow").classList.toggle("hidden", !payload.kk9Room);
    $("confSlotsList").replaceChildren(...(result.dateSlots || dateSlots).map(slot => element("li", "", `${dateLabel(slot.date, true)} · ${slot.startTime} - ${slot.endTime}`)));
    if (DEMO_MODE) setText("confirmationMessage", "Demo request complete. No real booking or email was sent.");
    showPage("success", "status", true);
  } catch (error) {
    showMessage("submissionMessage", error.unsure ? error.message : "Submission failed: " + error.message);
    if (!pages.details.classList.contains("active") && selectedFacility) showPage("details", "facilities");
  } finally { submitting = false; $("submitButton").disabled = false; setText("submitButton", "Submit booking request"); if ($("submissionMessage").classList.contains("info")) hideMessage("submissionMessage"); }
}
// The connection dropped while sending. Looks in My bookings to see whether the booking was saved.
async function findSentBooking(payload, sentAt) {
  const unsure = new Error("We could not confirm your booking because the connection was lost. Wait a minute, then look in My bookings before you send it again, so you don't book twice.");
  unsure.unsure = true;
  showMessage("submissionMessage", "We lost the connection. Checking whether your booking was saved…", "info");
  await new Promise(done => setTimeout(done, 4000));
  let data;
  try { data = await callAccountApi("getMyBookings"); } catch (e) { throw unsure; }
  const key = slots => slots.map(s => s.date + s.startTime + s.endTime).sort().join();
  const found = data.bookings.find(b => b.status === "PENDING" && normalizeName(b.facility) === normalizeName(payload.facility) && b.submitted > sentAt - 10 * 60000 && key(b.slots) === key(payload.dateSlots));
  if (!found) throw unsure;
  return { success: true, bookingId: found.bookingId };
}
function plainWords(text) { return text.toLowerCase().replace(/[‘’]/g, "'"); }
function renderFaq() {
  const words = plainWords($("faqSearch").value).split(/\s+/).filter(Boolean);
  const items = [...document.querySelectorAll("#faqItems details")];
  const found = items.filter(item => { const text = plainWords(item.textContent); return words.every(word => text.includes(word)); });
  // A search with no answer in the chosen category shows the answers from the others.
  if (words.length && found.length && !found.some(item => faqFilter === "all" || item.dataset.category === faqFilter)) faqFilter = "all";
  let count = 0;
  items.forEach(item => {
    const visible = found.includes(item) && (faqFilter === "all" || item.dataset.category === faqFilter);
    item.hidden = !visible; if (visible) count++;
  });
  $("faqEmpty").classList.toggle("hidden", count > 0);
  document.querySelectorAll("[data-faq-filter]").forEach(button => button.classList.toggle("active", button.dataset.faqFilter === faqFilter));
}

document.addEventListener("click", event => {
  const link = event.target.closest("[data-view]");
  if (!link) return;
  event.preventDefault();
  // The menu always opens the full list, not an earlier search.
  if (link.dataset.view === "facilities" && link.closest("header, footer")) { $("searchName").value = ""; setFilter("all"); }
  navigate(link.dataset.view);
});
document.querySelector(".skip-link").addEventListener("click", event => { event.preventDefault(); $("main").focus(); $("main").scrollIntoView(); });
$("draftContinue").addEventListener("click", returnToBooking);
$("draftDiscard").addEventListener("click", () => { discardBooking(); resetPersonalForm(); });
window.addEventListener("beforeunload", event => { if (submitting) event.preventDefault(); });
$("searchForm").addEventListener("submit", event => { event.preventDefault(); setFilter($("facilityType").value); navigate("facilities"); });
$("searchName").addEventListener("input", renderFacilities);
$("facilityType").addEventListener("change", () => setFilter($("facilityType").value));
document.querySelectorAll("[data-filter]").forEach(button => button.addEventListener("click", () => setFilter(button.dataset.filter)));
$("detailBookButton").addEventListener("click", () => openFacility(detailedFacility));
$("viewFullCalendar").addEventListener("click", () => openFacility(detailedFacility));
$("backToFacilities").addEventListener("click", () => navigate("facilities"));
// A date being typed changes with every key, so wait until the typing stops (or the box is left).
[[startDate, true], [endDate, false]].forEach(([input, isStart]) => {
  let typedAt = 0, timer = 0;
  const apply = () => { clearTimeout(timer); timer = 0; typedAt = 0; updateDates(isStart); };
  input.addEventListener("keydown", event => { if (event.key !== "Tab") typedAt = Date.now(); if (timer) { clearTimeout(timer); timer = setTimeout(apply, 900); } });
  input.addEventListener("change", () => { clearTimeout(timer); if (Date.now() - typedAt < 1500) timer = setTimeout(apply, 900); else apply(); });
  input.addEventListener("blur", () => { if (timer) apply(); });
});
$("continueButton").addEventListener("click", () => { if (signedIn()) showDetailsForm(); else showLogin("details", "Log in to finish your booking. Your selected slots are kept."); });
["backToBooking", "formBack", "editBooking"].forEach(id => $(id).addEventListener("click", backToDates));
$("refreshMyBookings").addEventListener("click", () => loadMyBookings());
bookingForm.addEventListener("submit", submitBooking);
// The form's own check would stop an invalid form before submitBooking runs, so keep this up to date while typing.
// The browser writes its own "fill in this field" messages in the visitor's language; keep them in English.
bookingForm.addEventListener("invalid", event => {
  const field = event.target;
  if (!field.validity.valueMissing || field.validity.customError) return;
  field.setCustomValidity(field.type === "checkbox" ? "Please tick this box to continue." : field.type === "file" ? "Please attach the application letter (PDF)." : "Please fill in this field.");
  field.dataset.englishMessage = "1";
}, true);
// Before the browser checks the form again: the page may have filled fields in since.
$("submitButton").addEventListener("click", () => [...bookingForm.elements].forEach(clearEnglishMessage));
["input", "change"].forEach(type => bookingForm.addEventListener(type, event => clearEnglishMessage(event.target), true));
$("letterFile").addEventListener("change", checkLetter);
$("letterRemove").addEventListener("click", () => { $("letterFile").value = ""; renderLetter(); $("letterFile").focus(); });
// "blur" too: the browser sends no "change" when the same wrong text is typed again.
["change", "blur"].forEach(type => {
  $("matricNumber").addEventListener(type, validateMatric);
  $("phone").addEventListener(type, validatePhone);
  $("kk9Room").addEventListener(type, validateKk9Room);
});
bookingForm.addEventListener("input", event => { if (event.target.id === "bookerName") nameTyped = true; saveDraft(); });
$("phone").addEventListener("input", typePhone);
$("kk9Student").addEventListener("change", () => { renderKk9(); if ($("kk9Student").checked) $("kk9Room").focus(); });
$("kk9Room").addEventListener("input", () => { if ($("kk9Room").getAttribute("aria-invalid") === "true") validateKk9Room(); });
$("matricNumber").addEventListener("input", () => { if ($("matricNumber").getAttribute("aria-invalid") === "true") validateMatric(); });
$("newBooking").addEventListener("click", () => { setFilter("all"); $("searchName").value = ""; renderFacilities(); navigate("facilities"); });
// Questions are sent by the booking server to the JTK contact email (set by managers in
// the admin dashboard), with Reply-To set to the visitor's Google address.
function showContact() {
  $("questionNote").textContent = signedIn()
    ? "Sent straight to JTK from " + auth.email + ". JTK replies to that email."
    : "You'll be asked to log in with Google first, so JTK can reply to you.";
  const link = $("contactEmailLink");
  if (contactEmail) { link.href = "mailto:" + contactEmail; link.textContent = contactEmail; $("contactEmailLine").classList.remove("hidden"); }
  else $("contactEmailLine").classList.add("hidden");
}
let sendingQuestion = false;
async function sendQuestion() {
  const question = $("questionText").value.trim();
  if (question.length < 5) {
    showMessage("questionMessage", "Please write your question (at least a few words).");
    $("questionText").focus();
    return;
  }
  if (!signedIn()) { showLogin("question", "Log in with Google to send your question. What you typed is kept."); return; }
  if (sendingQuestion) return;
  sendingQuestion = true;
  const button = $("questionSend");
  button.disabled = true; button.textContent = "Sending…";
  hideMessage("questionMessage");
  try {
    await callAccountApi("askQuestion", { question, bookingId: lastBookingId || "" });
    $("questionText").value = "";
    showMessage("questionMessage", "Sent! JTK will reply to " + auth.email + ".", "success");
  } catch (error) {
    if (error.loginExpired) showLogin("question", "Your login expired. Log in again to send your question. What you typed is kept.");
    else showMessage("questionMessage", error.message || "Could not send your question. Please try again.");
  } finally {
    sendingQuestion = false;
    button.disabled = false; button.textContent = "Send to JTK";
  }
}
$("questionForm").addEventListener("submit", event => { event.preventDefault(); sendQuestion(); });
$("faqSearch").addEventListener("input", renderFaq);
document.querySelectorAll("[data-faq-filter]").forEach(button => button.addEventListener("click", () => { faqFilter = button.dataset.faqFilter; renderFaq(); }));
// ---------- Google login ----------
// Bookers log in with Google. The page keeps the Google ID token (valid about 1 hour) and sends
// it with every booking request; the Apps Script checks it with Google before trusting it.
let bookerEmail = ""; // whose details are on this page, so the next person never sees them
let nameTyped = false; // the person changed the filled-in name themselves
let auth = null, afterLogin = null, myBookingsLoaded = false, myProfile = null, googleReady = false;
function decodeJwt(token) {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const bytes = Uint8Array.from(atob(part), c => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch (e) { return null; }
}
function signedIn() { return !!(auth && auth.exp * 1000 > Date.now() + 60000); }
function loadAuth() {
  try { const saved = JSON.parse(localStorage.getItem(AUTH_KEY) || "null"); if (saved && saved.credential && emailType(saved.email)) auth = saved; else localStorage.removeItem(AUTH_KEY); } catch (e) {}
}
function setAuth(credential) {
  const info = decodeJwt(credential);
  if (!info || !info.email || !emailType(info.email)) return false;
  const previous = bookerEmail || (auth && auth.email);
  auth = { credential, email: String(info.email).toLowerCase(), name: info.name || "", picture: info.picture || "", exp: Number(info.exp) || 0 };
  if (previous !== auth.email) { myProfile = null; myBookingsLoaded = false; myBookings = []; if (previous) clearPersonal(); }
  bookerEmail = auth.email;
  try { localStorage.setItem(AUTH_KEY, JSON.stringify(auth)); } catch (e) {}
  return true;
}
function resetPersonalForm() {
  bookingForm.reset(); nameTyped = false; renderLetter(); hideMessage("submissionMessage");
  ["matricError", "phoneError", "emailError", "kk9RoomError"].forEach(id => $(id).classList.add("hidden"));
  renderBookerType();
}
// Removes everything the last person typed or saw. The chosen facility and times may stay.
function clearPersonal() {
  $("myBookingsList").replaceChildren(); ["myBookingsMessage", "questionMessage", "reportMessage"].forEach(hideMessage);
  resetPersonalForm();
  $("questionForm").reset(); $("reportForm").reset(); renderReportPhoto(); renderReportType();
  lastBookingId = ""; reportBookingId = "";
  ["confBookingId", "confName", "confEmail", "confOrg", "confPurpose", "confLetter", "confRoom"].forEach(id => setText(id, "—"));
  $("confSlotsList").replaceChildren();
}
// forget=false keeps the form as it is (used when only the 1-hour token ran out).
function signOut(forget = true) {
  const had = auth && auth.email;
  auth = null; myProfile = null; myBookingsLoaded = false;
  try { localStorage.removeItem(AUTH_KEY); } catch (e) {}
  if (forget && had && window.google && google.accounts && google.accounts.id) google.accounts.id.disableAutoSelect();
  if (forget) { bookerEmail = ""; clearPersonal(); discardBooking(); }
  myBookings = []; myBlocked = ""; renderBlocked(); myActive = { count: 0, limit: 0 }; renderLimit(); updateBookingSummary();
  renderAccount();
}
function renderAccount() {
  const area = $("accountArea");
  if (signedIn()) {
    const chip = element("a", "account-chip"); chip.href = "#status"; chip.dataset.view = "status"; chip.title = "My bookings · " + auth.email;
    const avatar = element("span", "avatar", (auth.name || auth.email).trim().charAt(0).toUpperCase());
    if (auth.picture) { const img = document.createElement("img"); img.src = auth.picture; img.alt = ""; img.referrerPolicy = "no-referrer"; img.onerror = () => img.remove(); avatar.append(img); }
    chip.append(avatar, element("span", "account-name", auth.name ? auth.name.split(" ")[0] : auth.email));
    const out = element("button", "logout-button", "Log out"); out.type = "button";
    out.addEventListener("click", () => { signOut(); navigate("home"); });
    area.replaceChildren(chip, out);
  } else {
    const login = element("button", "button login-button", "Log in"); login.type = "button"; login.dataset.view = "login";
    area.replaceChildren(login);
  }
  $("signedInAs").textContent = auth ? "Booking as " + (auth.name ? auth.name + " · " : "") + auth.email + " · " + (emailType(auth.email) === "STAFF" ? "UM staff" : "Student") : "";
}
function showLogin(next = null, reason = "") {
  afterLogin = next;
  setText("loginReason", reason || "Log in with your UM email to book KK9 facilities and follow your bookings.");
  hideMessage("loginMessage");
  showPage("login", "", location.hash === "#details");
  renderGoogleButton();
}
function setupGoogle() {
  if (googleReady) return true;
  if (!(window.google && google.accounts && google.accounts.id)) return false;
  google.accounts.id.initialize({ client_id: GOOGLE_CLIENT_ID, callback: onGoogleCredential, auto_select: true, cancel_on_tap_outside: true, use_fedcm_for_prompt: true });
  googleReady = true;
  return true;
}
let googleWait = null;
function renderGoogleButton() {
  if (!setupGoogle()) {
    if (googleWait) return;
    showMessage("loginMessage", "Loading Google sign-in…", "loading");
    let tries = 0;
    googleWait = setInterval(() => {
      if (setupGoogle()) { clearInterval(googleWait); googleWait = null; hideMessage("loginMessage"); renderGoogleButton(); }
      else if (++tries > 40) { clearInterval(googleWait); googleWait = null; showMessage("loginMessage", "Google sign-in could not load. Check your connection, then reload the page."); }
    }, 250);
    return;
  }
  const box = $("googleButton");
  if (box.dataset.rendered) return; // Google draws it once; drawing again adds a second button
  box.dataset.rendered = "1";
  google.accounts.id.renderButton(box, { theme: "filled_blue", size: "large", shape: "pill", text: "continue_with", locale: "en", width: Math.min(320, box.clientWidth || 320) });
}
const UM_ONLY_TEXT = "can't be used here. Please use your UM email: @siswa.um.edu.my for students or @um.edu.my for UM staff.";
function onGoogleCredential(response) {
  const info = response && response.credential && decodeJwt(response.credential);
  if (info && info.email && !emailType(info.email)) {
    google.accounts.id.disableAutoSelect(); // or Google would pick the same account again
    if (!pages.login.classList.contains("active")) showLogin(afterLogin);
    showMessage("loginMessage", info.email + " " + UM_ONLY_TEXT);
    return;
  }
  if (!response || !response.credential || !setAuth(response.credential)) { showMessage("loginMessage", "Google sign-in did not complete. Please try again."); return; }
  renderAccount();
  const next = afterLogin; afterLogin = null;
  const onLoginPage = pages.login.classList.contains("active");
  const profileReady = loadProfile();
  if (next === "question") { navigate("contact"); showContact(); setTimeout(() => $("contact").scrollIntoView({ block: "center" }), 60); sendQuestion(); }
  else if (next === "report") { navigate("report"); sendReport(); }
  else if (next === "details") {
    if (selectedBlocks().length && isBookable(selectedFacility)) { showDetailsForm(); profileReady.then(fillFromAccount); }
    else navigate("facilities");
  } else if (next === "status" || onLoginPage) { showPage("status", "status", onLoginPage); loadMyBookings(); }
  else if (pages.status.classList.contains("active")) loadMyBookings();
}
// Quietly renews an expired login when Google still remembers the person (no click needed).
function renewLogin() {
  if (signedIn() || !auth || !setupGoogle()) return;
  try { google.accounts.id.prompt(); } catch (e) {}
}
async function callAccountApi(action, extra = {}) {
  const response = await fetch(APPS_SCRIPT_URL, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify(Object.assign({ action, idToken: auth.credential }, extra)) });
  let result;
  try { result = await response.json(); } catch (e) { throw new Error("The booking system did not answer. Please try again in a moment."); }
  if (!result || !result.success) {
    const message = (result && result.message) || "Something went wrong.";
    if (/please sign in (again|with google)/i.test(message)) { signOut(false); const err = new Error(message); err.loginExpired = true; throw err; }
    throw new Error(message);
  }
  return result.data;
}
async function loadProfile() {
  if (!signedIn()) return null;
  try { const data = await callAccountApi("getMyBookings"); myProfile = data.profile; renderMyBookings(data); return data; } catch (e) { return null; }
}
function fillFromAccount() {
  if (!auth) return;
  $("email").value = auth.email;
  const p = myProfile || {};
  const fill = (id, value) => { if (value && !$(id).value.trim()) $(id).value = value; };
  // The name from their last booking (as on the matric card) wins over the Google name.
  if (p.bookerName && !nameTyped && $("bookerName").value.trim() === (auth.name || "").trim()) $("bookerName").value = "";
  fill("bookerName", p.bookerName || auth.name);
  fill("phone", p.phone);
  fill("kk9Room", p.kk9Room); // shown only once they tick "I am a KK9 student" again
  renderBookerType();
  // A matric number saved from an older booking is not reused as a staff ID.
  if (bookerType === (p.bookerType || "STUDENT")) { fill("matricNumber", p.matricNumber); fill("organisation", p.organisation); }
  validateEmail(); validateMatric(); validatePhone();
}
const STATUS_STYLE = { PENDING: "pending", APPROVED: "success", REJECTED: "danger", CANCELLED: "muted" };
async function loadMyBookings() {
  const signedOut = !signedIn();
  $("myBookingsSignedOut").classList.toggle("hidden", !signedOut);
  $("refreshMyBookings").classList.toggle("hidden", signedOut);
  if (signedOut) { renderAccount(); renderLimit(); $("myBookingsList").replaceChildren(); hideMessage("myBookingsMessage"); renewLogin(); return; }
  showMessage("myBookingsMessage", myBookingsLoaded ? "Checking for changes…" : "Loading your bookings…", "loading");
  try {
    const data = await callAccountApi("getMyBookings");
    myProfile = data.profile;
    renderMyBookings(data);
  } catch (error) {
    if (error.loginExpired) { showLogin("status", "Your login has expired. Log in again to see your bookings."); return; }
    showMessage("myBookingsMessage", error.message);
  }
}
function renderLimit() {
  const { count, limit } = myActive, full = limit > 0 && count >= limit;
  const show = signedIn() && limit > 0;
  setText("myLimit", show ? `You have ${count} of ${limit} active ${limit === 1 ? "booking" : "bookings"}. A booking is active until it has finished, or is cancelled or rejected.` : "");
  $("myLimit").classList.toggle("hidden", !show);
  if (signedIn() && full) showMessage("limitNotice", `You already have ${count} active ${count === 1 ? "booking" : "bookings"} and the limit is ${limit}, so a new request will not be accepted. You can book again once one has finished or been cancelled.`, "warning");
  else hideMessage("limitNotice");
}
function renderBlocked() {
  ["blockedNotice", "myBlockedNotice"].forEach(id => { if (myBlocked) showMessage(id, myBlocked, "error"); else hideMessage(id); });
}
function renderMyBookings(data) {
  myBlocked = data.blocked || ""; renderBlocked();
  const bookings = data.bookings;
  myActive = { count: data.activeCount || 0, limit: data.activeLimit || 0 };
  renderLimit();
  myBookings = bookings; updateBookingSummary();
  myBookingsLoaded = true;
  hideMessage("myBookingsMessage");
  $("myBookingsSignedOut").classList.add("hidden");
  $("refreshMyBookings").classList.remove("hidden");
  if (!bookings.length) {
    const empty = element("section", "panel login-prompt");
    empty.append(element("h2", "", "No bookings yet"), element("p", "muted", "Bookings you make while logged in as " + auth.email + " appear here."));
    const go = element("a", "button primary", "Book a facility"); go.href = "#facilities"; go.dataset.view = "facilities"; empty.append(go);
    $("myBookingsList").replaceChildren(empty); return;
  }
  $("myBookingsList").replaceChildren(...bookings.map(bookingCard));
}
function bookingCard(b) {
  const card = element("article", "panel my-booking");
  const head = element("div", "my-booking-head");
  const titleBox = element("div", "");
  titleBox.append(element("h2", "", facilityInfo(b.facility).title), element("p", "small muted", "Booking ID " + b.bookingId));
  head.append(titleBox, element("span", "pill " + (STATUS_STYLE[b.status] || ""), "● " + (b.status || "UNKNOWN")));
  const slots = element("ul", "slot-list");
  slots.append(...b.slots.map(slot => element("li", "", `${dateLabel(slot.date, true)} · ${slot.startTime} - ${slot.endTime}`)));
  card.append(head, slots);
  if (b.purpose) card.append(element("p", "small muted", "Purpose: " + b.purpose));
  if (b.status === "REJECTED") card.append(element("p", "message error my-booking-comment", "This booking was not approved." + (b.comment ? " Reason: " + b.comment : "")));
  else if (b.comment === "Cancelled by the booker on the website.") card.append(element("p", "message info my-booking-comment", "You cancelled this booking."));
  else if (b.comment) card.append(element("p", "message info my-booking-comment", (/^Cancelled automatically:/.test(b.comment) ? "" : "Note from JTK: ") + b.comment));
  if (b.rating) card.append(element("p", "small muted", `Your rating: ${"★".repeat(b.rating)}${"☆".repeat(5 - b.rating)} (${b.rating} of 5)`));
  if (b.canRate) card.append(ratingForm(b));
  if (b.status === "APPROVED") {
    const extras = element("div", "my-booking-actions");
    const coming = b.slots.filter(slot => klTime(slot.date, slot.endTime) > Date.now());
    if (coming.length) {
      const box = calendarBox(b, coming), button = element("button", "button outline", "Add to calendar");
      button.type = "button"; button.setAttribute("aria-expanded", "false");
      button.addEventListener("click", () => button.setAttribute("aria-expanded", String(!box.classList.toggle("hidden"))));
      extras.append(button);
      card.append(extras, box);
    } else card.append(extras);
    const report = element("button", "text-button", "Report a problem"); report.type = "button";
    report.addEventListener("click", () => openReport(b.facility, b.bookingId));
    extras.append(report);
  }
  if (b.canCancel) {
    const actions = element("div", "my-booking-actions");
    const cancel = element("button", "button outline danger-outline", "Cancel booking"); cancel.type = "button";
    cancel.addEventListener("click", () => confirmCancel(b, actions));
    actions.append(cancel); card.append(actions);
  }
  return card;
}
// ---------- Add to calendar ----------
// Approved times only. Everything is made in the browser; nothing is sent to the booking server.
const CALENDAR_PLACE = "Tun Syed Zahiruddin Residential College (KK9), Universiti Malaya";
function klTime(date, time) { return Date.parse(`${date}T${time}:00+08:00`); }
function utcStamp(ms) { return new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, ""); }
function calendarTitle(b) { return facilityInfo(b.facility).title + " (KK9 booking)"; }
function googleCalendarUrl(b, slot) {
  return "https://calendar.google.com/calendar/render?" + new URLSearchParams({
    action: "TEMPLATE", text: calendarTitle(b), dates: utcStamp(klTime(slot.date, slot.startTime)) + "/" + utcStamp(klTime(slot.date, slot.endTime)),
    location: CALENDAR_PLACE, details: "Booking ID " + b.bookingId
  });
}
function calendarFile(b, slots) {
  const safe = text => String(text).replace(/([\\;,])/g, "\\$1").replace(/\r?\n/g, "\\n");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//KK9//Reserve-Q//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH"];
  slots.forEach(slot => lines.push("BEGIN:VEVENT",
    `UID:${b.bookingId}-${utcStamp(klTime(slot.date, slot.startTime))}@kk9booking.pages.dev`, "DTSTAMP:" + utcStamp(Date.now()),
    "DTSTART:" + utcStamp(klTime(slot.date, slot.startTime)), "DTEND:" + utcStamp(klTime(slot.date, slot.endTime)),
    "SUMMARY:" + safe(calendarTitle(b)), "LOCATION:" + safe(CALENDAR_PLACE), "DESCRIPTION:" + safe("Booking ID " + b.bookingId),
    "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT1H", "DESCRIPTION:" + safe(calendarTitle(b)), "END:VALARM", "END:VEVENT"));
  lines.push("END:VCALENDAR");
  // Calendar files allow at most 75 characters per line; longer ones continue after a space.
  return lines.map(line => line.replace(/(.{70})(?=.)/g, "$1\r\n ")).join("\r\n") + "\r\n";
}
function calendarBox(b, slots) {
  const box = element("div", "calendar-box hidden");
  slots.forEach(slot => {
    const link = element("a", "button outline", "Google Calendar" + (slots.length > 1 ? ` · ${dateLabel(slot.date)}, ${slot.startTime}` : ""));
    link.href = googleCalendarUrl(b, slot); link.target = "_blank"; link.rel = "noopener noreferrer";
    box.append(link);
  });
  const file = element("button", "button outline", "iPhone, Outlook or other"); file.type = "button";
  file.addEventListener("click", () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([calendarFile(b, slots)], { type: "text/calendar;charset=utf-8" }));
    link.download = b.bookingId + ".ics";
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  });
  box.append(file, element("p", "small muted", "\"iPhone, Outlook or other\" saves a calendar file" + (slots.length > 1 ? " with all your times" : "") + "; open it to add the booking. If the booking changes later, update your calendar yourself."));
  return box;
}
// ---------- Rating after use ----------
function ratingForm(b) {
  const form = element("form", "rating-form"), stars = element("fieldset", "rating-stars");
  stars.append(element("legend", "", "How was the facility?"));
  let rating = 0;
  const labels = [1, 2, 3, 4, 5].map(value => {
    const label = element("label", ""), input = document.createElement("input");
    input.type = "radio"; input.name = "rating-" + b.bookingId; input.value = value; input.setAttribute("aria-label", value + (value === 1 ? " star" : " stars"));
    input.addEventListener("change", () => { rating = value; labels.forEach((l, i) => l.classList.toggle("on", i < value)); });
    const star = element("span", "", "★"); star.setAttribute("aria-hidden", "true");
    label.append(input, star);
    return label;
  });
  stars.append(...labels);
  const comment = element("textarea", ""); comment.maxLength = 500; comment.rows = 2; comment.placeholder = "Anything JTK should know? (optional)"; comment.setAttribute("aria-label", "Comment (optional)");
  const group = element("div", "form-group"); group.append(comment);
  const send = element("button", "button primary", "Send rating"); send.type = "submit";
  const message = element("p", "message error hidden"); message.setAttribute("role", "alert");
  form.append(stars, group, message, send);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    message.classList.add("hidden");
    if (!rating) { message.textContent = "Please choose 1 to 5 stars."; message.classList.remove("hidden"); return; }
    send.disabled = true; send.textContent = "Sending…";
    try {
      renderMyBookings(await callAccountApi("sendFeedback", { bookingId: b.bookingId, rating, comment: comment.value.trim() }));
      showMessage("myBookingsMessage", "Thank you! Your rating was sent to JTK.", "success");
      $("myBookingsMessage").scrollIntoView({ block: "center" });
    } catch (error) {
      if (error.loginExpired) { showLogin("status", "Your login has expired. Log in again, then send your rating."); return; }
      message.textContent = error.message; message.classList.remove("hidden");
      send.disabled = false; send.textContent = "Send rating";
    }
  });
  return form;
}
// ---------- Report a problem ----------
let sendingReport = false, reportBookingId = "";
function fillReportFacilities() {
  const select = $("reportFacility"), chosen = select.value;
  const option = (value, text) => { const node = element("option", "", text); node.value = value; return node; };
  select.replaceChildren(option("", "Choose a facility"), ...facilities.map(f => option(f.facility, title(f))), option("Other area", "Other area in KK9"));
  select.value = chosen;
}
function openReport(facilityName, bookingId = "") {
  navigate("report");
  const match = facilities.find(f => normalizeName(f.facility) === normalizeName(facilityName || ""));
  $("reportFacility").value = match ? match.facility : "";
  reportBookingId = match ? bookingId : "";
  hideMessage("reportMessage");
}
// Broken things go to the UM Helpdesk, so the rest of the form is hidden. A website problem has no facility.
function renderReportType() {
  const type = $("reportType").value, helpdesk = type === "HELPDESK";
  $("reportHelpdesk").classList.toggle("hidden", !helpdesk);
  $("reportRest").classList.toggle("hidden", helpdesk);
  $("reportFacilityGroup").classList.toggle("hidden", helpdesk || type === "Website problem");
  hideMessage("reportMessage");
}
function renderReportPhoto() {
  const file = $("reportPhoto").files[0];
  setText("reportPhotoName", file ? file.name : "No picture chosen");
  $("reportPhotoRemove").classList.toggle("hidden", !file);
}
// Makes the picture small enough to send (max 1600 px, JPEG). This also drops hidden details such as where it was taken.
async function shrinkPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise((ok, fail) => { image.onload = ok; image.onerror = () => fail(new Error("This picture could not be opened. Please use a JPG or PNG.")); image.src = url; });
    const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const pen = canvas.getContext("2d");
    pen.fillStyle = "#fff"; pen.fillRect(0, 0, canvas.width, canvas.height); pen.drawImage(image, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.8, 0.6, 0.4]) {
      const data = canvas.toDataURL("image/jpeg", quality);
      if (data.length < 900000) return data.split(",")[1];
    }
    throw new Error("This picture is too detailed to send. Please use a smaller one.");
  } finally { URL.revokeObjectURL(url); }
}
async function sendReport() {
  if (sendingReport) return;
  const type = $("reportType").value, facility = type === "Website problem" ? "Website" : $("reportFacility").value, description = $("reportText").value.trim();
  if (type === "HELPDESK") return;
  if (!facility || !type || description.length < 5) {
    showMessage("reportMessage", !type ? "Please choose what kind of problem it is." : !facility ? "Please choose the facility." : "Please describe the problem (at least a few words).");
    $(!type ? "reportType" : !facility ? "reportFacility" : "reportText").focus();
    return;
  }
  if (!signedIn()) { showLogin("report", "Log in with Google to send your report. What you filled in is kept."); return; }
  sendingReport = true;
  const button = $("reportSend"), file = $("reportPhoto").files[0];
  button.disabled = true; button.textContent = "Sending…"; hideMessage("reportMessage");
  try {
    const details = { facility, type, description, bookingId: type === "Website problem" ? "" : reportBookingId };
    if (file) details.photo = { data: await shrinkPhoto(file) };
    const result = await callAccountApi("reportProblem", details);
    $("reportForm").reset(); reportBookingId = ""; renderReportPhoto(); renderReportType();
    showMessage("reportMessage", "Thank you! Your report " + result.id + " was sent to JTK.", "success");
  } catch (error) {
    if (error.loginExpired) showLogin("report", "Your login expired. Log in again to send your report. What you filled in is kept.");
    else showMessage("reportMessage", error.message || "Could not send your report. Please try again.");
  } finally { sendingReport = false; button.disabled = false; button.textContent = "Send report"; }
}
$("reportForm").addEventListener("submit", event => { event.preventDefault(); sendReport(); });
$("reportFacility").addEventListener("change", () => { reportBookingId = ""; });
$("reportType").addEventListener("change", renderReportType);
$("reportPhoto").addEventListener("change", renderReportPhoto);
$("reportPhotoRemove").addEventListener("click", () => { $("reportPhoto").value = ""; renderReportPhoto(); $("reportPhoto").focus(); });
$("detailReport").addEventListener("click", () => openReport(detailedFacility.facility));
function confirmCancel(b, actions) {
  const yes = element("button", "button danger", "Yes, cancel it"); yes.type = "button";
  const no = element("button", "button outline", "Keep it"); no.type = "button";
  const msg = element("p", "small", "Cancel " + b.bookingId + "? This frees the slot for others and cannot be undone here.");
  const before = [...actions.children];
  hideMessage("myBookingsMessage");
  actions.replaceChildren(msg, yes, no);
  no.addEventListener("click", () => { actions.replaceChildren(...before); before[0].focus(); });
  yes.addEventListener("click", async () => {
    yes.disabled = no.disabled = true; yes.textContent = "Cancelling…";
    msg.textContent = "Cancelling " + b.bookingId + ". This can take up to 20 seconds. Please keep this page open."; msg.setAttribute("role", "status");
    try {
      const data = await callAccountApi("cancelMyBooking", { bookingId: b.bookingId });
      renderMyBookings(data);
      showMessage("myBookingsMessage", b.bookingId + " was cancelled. A confirmation email is on its way.", "success");
    } catch (error) {
      if (error.loginExpired) { showLogin("status", "Your login has expired. Log in again, then cancel the booking."); return; }
      actions.replaceChildren(element("p", "message error", error.message));
    }
  });
}
loadAuth();
if (auth) bookerEmail = auth.email;
renderAccount();
window.addEventListener("load", () => { setupGoogle(); if (auth && !signedIn()) renewLogin(); });

initializeApp().then(async () => {
  // The browser may have kept the last choice in the facility type box.
  setFilter($("facilityType").value || "all");
  await restoreDraft();
  if (location.hash) followAddress();
  appReady = true;
  renderDraftBar();
});
