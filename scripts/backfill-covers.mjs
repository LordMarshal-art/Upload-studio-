#!/usr/bin/env node

const supabaseUrl = process.env.SUPABASE_URL?.trim();
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

if (!supabaseUrl || !serviceRoleKey) {
  throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY before running this script.");
}

const baseUrl = new URL(supabaseUrl);
const apiBase = baseUrl.toString().replace(/\/+$/, "");
const artworkBucket = "485-artwork";
const previewBucket = "485-previews";
const coversToMove = [
  { id: "2a8d2e02-75ad-4dc0-a0a7-495af1841dda", title: "333", destination: "covers/333.jpg" },
  { id: "43435ee6-d599-4b7a-a73a-1e1483f7e534", title: "ice", destination: "covers/ice.jpg" }
];
const expectedApprovedTitles = ["333", "ice", "222", "killer", "Wind"];

function headers(extra = {}) {
  return {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    ...extra
  };
}

function objectUrl(bucket, path) {
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  return `${apiBase}/storage/v1/object/${encodeURIComponent(bucket)}/${encodedPath}`;
}

async function ensureOk(response, operation) {
  if (response.ok) return;
  const body = await response.text();
  throw new Error(`${operation} failed (${response.status}): ${body}`);
}

function normalizeSourcePath(path) {
  if (typeof path !== "string" || !path.trim()) {
    throw new Error("The existing product has no cover_image_path.");
  }
  let normalized = path.trim().replace(/^\/+/, "");
  const prefixes = [`${previewBucket}/`, `${artworkBucket}/`];
  let strippedPrefix = true;
  while (strippedPrefix) {
    strippedPrefix = false;
    for (const prefix of prefixes) {
      if (normalized.startsWith(prefix)) {
        normalized = normalized.slice(prefix.length);
        strippedPrefix = true;
        break;
      }
    }
  }
  if (!normalized) throw new Error("The existing cover_image_path is empty after normalization.");
  return normalized;
}

async function getProduct(id) {
  const url = new URL(`${apiBase}/rest/v1/products`);
  url.searchParams.set("id", `eq.${id}`);
  url.searchParams.set("select", "id,title,cover_image_path");
  const response = await fetch(url, { headers: headers({ Accept: "application/json" }) });
  await ensureOk(response, `Loading product ${id}`);
  const rows = await response.json();
  if (!rows.length) throw new Error(`Product ${id} was not found.`);
  return rows[0];
}

async function copyCover(product) {
  const sourcePath = normalizeSourcePath(product.cover_image_path);
  const downloadResponse = await fetch(objectUrl(previewBucket, sourcePath), {
    headers: headers()
  });
  await ensureOk(downloadResponse, `Downloading ${product.title} cover from ${previewBucket}/${sourcePath}`);

  const image = Buffer.from(await downloadResponse.arrayBuffer());
  const contentType = downloadResponse.headers.get("content-type") || "image/jpeg";
  const uploadResponse = await fetch(objectUrl(artworkBucket, product.destination), {
    method: "POST",
    headers: headers({ "Content-Type": contentType, "x-upsert": "true" }),
    body: image
  });
  await ensureOk(uploadResponse, `Uploading ${artworkBucket}/${product.destination}`);

  const updateUrl = new URL(`${apiBase}/rest/v1/products`);
  updateUrl.searchParams.set("id", `eq.${product.id}`);
  const updateResponse = await fetch(updateUrl, {
    method: "PATCH",
    headers: headers({
      "Content-Type": "application/json",
      Prefer: "return=representation"
    }),
    body: JSON.stringify({ cover_image_path: product.destination })
  });
  await ensureOk(updateResponse, `Updating product ${product.id}`);
  const updatedRows = await updateResponse.json();
  if (!updatedRows.length || updatedRows[0].cover_image_path !== product.destination) {
    throw new Error(`Product ${product.id} was not updated to ${product.destination}.`);
  }
}

async function verifyApprovedBeats() {
  const url = new URL(`${apiBase}/rest/v1/products`);
  url.searchParams.set("select", "id,title,cover_image_path");
  url.searchParams.set("product_type", "eq.beat");
  url.searchParams.set("status", "eq.approved");
  url.searchParams.set("title", `in.(${expectedApprovedTitles.map(title => `"${title}"`).join(",")})`);
  const response = await fetch(url, { headers: headers({ Accept: "application/json" }) });
  await ensureOk(response, "Verifying approved beat covers");
  const rows = await response.json();

  console.log(JSON.stringify(rows, null, 2));
  const titles = new Set(rows.map(row => row.title));
  const missingTitles = expectedApprovedTitles.filter(title => !titles.has(title));
  const invalidCoverRows = rows.filter(row => !/^covers\/[^/]+$/.test(row.cover_image_path || ""));
  if (missingTitles.length || invalidCoverRows.length || rows.length !== expectedApprovedTitles.length) {
    throw new Error(
      `Approved beat verification failed. Missing titles: ${missingTitles.join(", ") || "none"}; ` +
      `rows not using covers/<filename>: ${invalidCoverRows.map(row => row.title).join(", ") || "none"}.`
    );
  }
}

for (const cover of coversToMove) {
  const product = await getProduct(cover.id);
  if (product.title !== cover.title) {
    throw new Error(`Expected product ${cover.id} to be "${cover.title}", received "${product.title}".`);
  }
  await copyCover({ ...product, ...cover });
  console.log(`Migrated ${cover.title} cover to ${artworkBucket}/${cover.destination}.`);
}

await verifyApprovedBeats();
