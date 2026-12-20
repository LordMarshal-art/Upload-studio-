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
  {
    id: "2a8d2e02-75ad-4dc0-a0a7-495af1841dda",
    title: "333",
    userId: "8b376bf4-a978-420f-92cd-20d76cc2d956",
    legacyPath: "8b376bf4-a978-420f-92cd-20d76cc2d956/2a8d2e02-75ad-4dc0-a0a7-495af1841dda/cover/1797801858791-896dbe3d1ab5f0c05fbe8d4a9a61045b.jpg",
    destination: "covers/333.jpg"
  },
  {
    id: "43435ee6-d599-4b7a-a73a-1e1483f7e534",
    title: "ice",
    userId: "8b376bf4-a978-420f-92cd-20d76cc2d956",
    legacyPath: "8b376bf4-a978-420f-92cd-20d76cc2d956/43435ee6-d599-4b7a-a73a-1e1483f7e534/cover/1797800791357-2311e128c181ace22e605043e1f63e5b.jpg",
    destination: "covers/ice.jpg"
  }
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
  if (typeof path !== "string" || !path.trim()) return null;
  let normalized = path.trim().replace(/^\/+/, "");
  if (/^https?:\/\//i.test(normalized)) return null;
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
  return normalized || null;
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

async function listLegacySourcePaths(product) {
  const prefix = `${product.userId}/${product.id}/cover`;
  const response = await fetch(`${apiBase}/storage/v1/object/list/${encodeURIComponent(previewBucket)}`, {
    method: "POST",
    headers: headers({ "Content-Type": "application/json", Accept: "application/json" }),
    body: JSON.stringify({
      prefix,
      limit: 100,
      offset: 0,
      sortBy: { column: "name", order: "desc" }
    })
  });
  await ensureOk(response, `Listing legacy covers under ${previewBucket}/${prefix}`);
  const objects = await response.json();
  return objects
    .filter(object => typeof object.name === "string" && /\.(?:jpe?g|png|webp)$/i.test(object.name))
    .map(object => object.name.includes("/") ? object.name : `${prefix}/${object.name}`)
    .filter(path => path.startsWith(`${prefix}/`));
}

async function tryDownloadSource(path, errors) {
  try {
    const response = await fetch(objectUrl(previewBucket, path), { headers: headers() });
    if (!response.ok) {
      errors.push(`${previewBucket}/${path}: HTTP ${response.status} ${await response.text()}`);
      return null;
    }

    const image = Buffer.from(await response.arrayBuffer());
    if (!image.length) {
      errors.push(`${previewBucket}/${path}: empty response`);
      return null;
    }
    return {
      image,
      contentType: response.headers.get("content-type") || "image/jpeg"
    };
  } catch (error) {
    errors.push(`${previewBucket}/${path}: ${error.message}`);
    return null;
  }
}

async function resolveSourceCover(product) {
  const candidatePaths = new Set();
  const dbPath = normalizeSourcePath(product.cover_image_path);
  if (dbPath && !dbPath.startsWith("covers/")) candidatePaths.add(dbPath);
  const knownLegacyPath = normalizeSourcePath(product.legacyPath);
  if (knownLegacyPath) candidatePaths.add(knownLegacyPath);

  const errors = [];
  for (const path of candidatePaths) {
    const source = await tryDownloadSource(path, errors);
    if (source) return source;
  }

  try {
    const listedPaths = await listLegacySourcePaths(product);
    for (const path of listedPaths) {
      if (candidatePaths.has(path)) continue;
      const source = await tryDownloadSource(path, errors);
      if (source) return source;
    }
  } catch (error) {
    errors.push(error.message);
  }

  throw new Error(`Could not find a source cover for ${product.title}. Attempts: ${errors.join("; ") || "no source objects found"}`);
}

async function copyCover(product) {
  const source = await resolveSourceCover(product);
  const uploadResponse = await fetch(objectUrl(artworkBucket, product.destination), {
    method: "POST",
    headers: headers({ "Content-Type": source.contentType, "x-upsert": "true" }),
    body: source.image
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
