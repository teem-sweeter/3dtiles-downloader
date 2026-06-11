# 3D Tiles Downloader - Architecture & Design Specification

This document provides a language-agnostic design specification of the 3D Tiles Downloader. It details the data structures, execution flows, and key algorithms of the latest thread-safe, batch-oriented implementation, providing a blueprint for porting this tool to other languages (such as Python, Go, Rust, C++, etc.).

---

## 1. Core Architecture

The downloader operates in three sequential phases:

```mermaid
graph TD
    A[Start: Download Main tileset.json] --> B[Phase 1: Metadata Discovery Recursive parsing of JSONs]
    B --> C[Phase 2: Batch Downloading Download slices in configured batch size with throttling]
    C --> D[Phase 3: Verification Post-download check & retry of missing files]
```

### 1.1 Concurrency & Safety Model
- **No Global Mutable Base URL**: To prevent race conditions during concurrent parsing of nested sub-tilesets, the URL resolution is fully context-driven. The `currentBaseUrl` is passed down the call stack as a local variable/parameter rather than using a global class property.
- **De-duplication**: Tracks all expected files using a set `allExpectedFiles` and downloaded files using a set `downloadedFiles` to avoid duplicate requests.
- **Pre-resolved URLs**: Every file (sub-tileset or slice) has its absolute remote URL resolved at the moment of discovery. The absolute URL is stored alongside its normalized local path.

---

## 2. Key Data Structures

- **`allExpectedFiles` (Set of Strings)**: Stores the normalized local relative destination paths (e.g., `Tile_+004_+004/Tile_L21_0uuuu300.b3dm`) of all files discovered during the metadata phase.
- **`expectedFileUrls` (Map/Dictionary of String -> String)**: Maps a normalized local path to its pre-resolved absolute remote URL (e.g., `https://example.com/model/Tile_L21.b3dm`). Used during the Verification phase to download missing files without re-evaluating paths.
- **`pendingSlices` (List of Objects/Structs)**: Stores slice items `{ normalizedPath, remoteUrl }` discovered during parsing to be downloaded in Phase 2.
- **`downloadedFiles` (Set of Strings)**: Tracks normalized local paths of files that have already successfully started downloading (or were skipped because they already exist on disk), preventing concurrent downloads of the same file.

---

## 3. Detailed Logic Flow & Pseudocode

### 3.1 Startup Flow (`Start(tilesetUrl)`)

1. Parse the main `tilesetUrl` to extract `rootBaseUrl` (origin + directory path) and `tilesetSign` (query parameters/SAS tokens).
2. Set `mainTilesetPath = "tileset.json"`.
3. Add `mainTilesetPath` to `allExpectedFiles` and map it to `tilesetUrl` in `expectedFileUrls`.
4. Call `DownloadFile(mainTilesetPath, tilesetUrl)`.
5. Read and parse local `tileset.json` into `tilesetData`.
6. Invoke recursive parsing: `ParseNode(tilesetData.root, baseDir="", currentBaseUrl=rootBaseUrl)`.
7. Wait for all sub-tileset JSON downloads and parsing to finish.
8. If `batchSize > 0`:
   - Split `pendingSlices` into chunks of size `batchSize`.
   - For each chunk:
     - Enqueue all slice downloads `DownloadFile(slice.normalizedPath, slice.remoteUrl)` to the concurrency pool.
     - Wait for the entire batch to complete before starting the next batch.
   - Else:
     - Enqueue all `pendingSlices` to the concurrency pool at once.
9. Call `VerifyAndRetry()`.

---

### 3.2 Recursive Parser (`ParseNode(node, baseDir, currentBaseUrl)`)

```text
FUNCTION ParseNode(node, baseDir, currentBaseUrl):
    IF node IS Null:
        RETURN

    // 1. Process 3D Tiles 1.0 content
    IF node.content IS NOT Null:
        HandleContent(node.content, baseDir, currentBaseUrl)

    // 2. Process 3D Tiles 1.1 contents array
    IF node.contents IS NOT Null AND IS Array:
        FOR EACH content IN node.contents:
            HandleContent(content, baseDir, currentBaseUrl)

    // 3. Process Implicit Tiling (Optional)
    IF node.extensions["3D_implicit_tiling"] IS NOT Null:
        HandleImplicitTiling(node.extensions["3D_implicit_tiling"])

    // 4. Traverse Children Recursively
    IF node.children IS NOT Null AND IS Array:
        FOR EACH child IN node.children:
            ParseNode(child, baseDir, currentBaseUrl)
```

---

### 3.3 Content Handler (`HandleContent(content, baseDir, currentBaseUrl)`)

```text
FUNCTION HandleContent(content, baseDir, currentBaseUrl):
    uri = content.uri OR content.url
    IF uri IS Null:
        RETURN

    relativePath = CleanUri(uri)                          // e.g. "../../Tile_L21.b3dm"
    cleanUri = Split(relativePath, '?')[0]
    rawPath = baseDir ? baseDir + '/' + cleanUri : cleanUri
    normalizedPath = POSIXNormalize(rawPath)               // e.g. "Tile_L21.b3dm"

    baseUrlWithSlash = currentBaseUrl.endsWith('/') ? currentBaseUrl : currentBaseUrl + '/'
    remoteUrl = ResolveURL(relativePath, baseUrlWithSlash) // e.g. "https://example.com/Tile_L21.b3dm"

    IF relativePath endsWith '.json':                      // Sub-tileset
        IF NOT allExpectedFiles.contains(normalizedPath):
            allExpectedFiles.add(normalizedPath)
            expectedFileUrls.set(normalizedPath, remoteUrl)
            
            // Queue sub-tileset immediately for parsing
            EnqueueTask(DownloadSubTileset(relativePath, currentBaseUrl))
    ELSE:                                                  // Tile slice file
        IF NOT allExpectedFiles.contains(normalizedPath):
            allExpectedFiles.add(normalizedPath)
            expectedFileUrls.set(normalizedPath, remoteUrl)
            pendingSlices.push({ normalizedPath, remoteUrl })
```

---

### 3.4 Nested Sub-Tileset Processor (`DownloadSubTileset(relativePath, parentBaseUrl)`)

```text
FUNCTION DownloadSubTileset(relativePath, parentBaseUrl):
    baseUrlWithSlash = parentBaseUrl.endsWith('/') ? parentBaseUrl : parentBaseUrl + '/'
    remoteUrl = ResolveURL(relativePath, baseUrlWithSlash)
    
    IF tilesetSign IS NOT Null:
        remoteUrl = remoteUrl + tilesetSign

    cleanUri = Split(relativePath, '?')[0]
    normalizedPath = POSIXNormalize(cleanUri)
    
    // Download the sub-tileset json
    DownloadFile(normalizedPath, remoteUrl)

    localJsonPath = PathJoin(outputDir, normalizedPath)
    TRY:
        subTilesetData = ReadJson(localJsonPath)
        childDir = POSIXDirname(relativePath)
        
        // Calculate the base URL of the child tileset
        subTilesetAbsoluteUrl = ResolveURL(relativePath, baseUrlWithSlash)
        nextBaseUrl = SubstringBeforeLastSlash(subTilesetAbsoluteUrl)
        
        ParseNode(subTilesetData.root, childDir, nextBaseUrl)
    CATCH err:
        LogError("Failed to parse sub-tileset: " + relativePath, err)
```

---

### 3.5 Core Download Action (`DownloadFile(normalizedPath, remoteUrl, retries)`)

```text
FUNCTION DownloadFile(normalizedPath, remoteUrl, retries = defaultRetries):
    destPath = PathJoin(outputDir, normalizedPath)

    // Concurrency lock/protection
    IF downloadedFiles.contains(normalizedPath):
        RETURN
    downloadedFiles.add(normalizedPath)

    TRY:
        // Resume check
        IF FileExists(destPath) AND FileSize(destPath) > 0:
            LogSkip("File exists: " + destPath)
            RETURN

        EnsureDirectoryExists(DirectoryName(destPath))

        // Apply rate limiting delay
        Throttle()

        LogDownloading(remoteUrl + " -> " + destPath)
        HttpResponse = HTTPGetStream(remoteUrl)
        WriteToDisk(HttpResponse.Stream, destPath)
        
    CATCH err:
        downloadedFiles.remove(normalizedPath)
        IF retries > 0:
            LogRetry("Retry downloading: " + normalizedPath)
            DownloadFile(normalizedPath, remoteUrl, retries - 1)
        ELSE:
            LogError("Download failed: " + normalizedPath, err)
```

---

### 3.6 Throttling / Rate Limiting (`Throttle()`)

To stagger requests and avoid overloading servers, the interval represents the minimum time (in milliseconds) required between the *starts* of any two HTTP requests.

```text
MUTEX lastRequestTimeMutex // Required in multi-threaded environments
GLOBAL lastRequestTime = 0

FUNCTION Throttle():
    IF interval <= 0:
        RETURN

    AcquireMutex(lastRequestTimeMutex)
    now = GetCurrentTimeMilliseconds()
    delay = 0

    IF now - lastRequestTime < interval:
        nextRequestTime = lastRequestTime + interval
        delay = nextRequestTime - now
        lastRequestTime = nextRequestTime
    ELSE:
        lastRequestTime = now

    ReleaseMutex(lastRequestTimeMutex)

    IF delay > 0:
        Sleep(delay)
```

---

### 3.7 Verification & Retry (`VerifyAndRetry()`)

```text
FUNCTION VerifyAndRetry():
    Log("Starting verification...")
    missingFiles = []
    
    FOR EACH expectedPath IN allExpectedFiles:
        localPath = PathJoin(outputDir, expectedPath)
        IF NOT FileExists(localPath) OR FileSize(localPath) == 0:
            missingFiles.push(expectedPath)

    IF missingFiles.length == 0:
        LogSuccess("All tiles downloaded successfully!")
        RETURN

    LogRetry("Redownloading " + missingFiles.length + " missing files...")
    failedFiles = []

    FOR EACH missingPath IN missingFiles:
        remoteUrl = expectedFileUrls.get(missingPath)
        IF remoteUrl IS Null:
            failedFiles.push({ path: missingPath, error: "URL not found" })
            CONTINUE

        localPath = PathJoin(outputDir, missingPath)
        TRY:
            EnsureDirectoryExists(DirectoryName(localPath))
            Throttle()
            
            LogDownloading("[Retry] " + remoteUrl + " -> " + localPath)
            HttpResponse = HTTPGetStream(remoteUrl)
            WriteToDisk(HttpResponse.Stream, localPath)
            
            IF FileSize(localPath) == 0:
                failedFiles.push({ path: missingPath, error: "Zero file size" })
        CATCH err:
            failedFiles.push({ path: missingPath, error: err.message })
```

---

## 4. Guidelines for Porting to Other Languages

### 4.1 URL Parsing & Relative Path Resolution
- **Client-Side Resolution**: Do not trust the remote server to parse relative directory traversal sequences (`..`). The porting language must resolve the relative path *locally* using its standard URL library.
  - *Python*: `urllib.parse.urljoin(base_url, relative_path)`
  - *Go*: `baseURL.Parse(relativePath)` (returns a resolved `*url.URL`)
  - *Rust*: `url::Url::options().base_url(Some(&base_url)).parse(relative_path)`
- **POSIX Separators**: Relative paths specified inside 3D Tiles (`tileset.json`) always use forward slashes `/`. Always parse them as POSIX paths, even if executing on Windows.

### 4.2 Throttling in Multi-Threaded vs Event-Driven Environments
- **JavaScript (Single-threaded, Event-driven)**: Because of the single-threaded event loop, updating `lastRequestTime` synchronously before the async `await` sleep ensures no two concurrent invocations read the same stale timestamp.
- **Go / Rust / C++ (Multi-threaded)**: You **must** wrap `lastRequestTime` with a mutex/atomic lock. Read and update the timestamp inside the lock synchronously, release the lock, and then perform the sleep. Otherwise, threads running in parallel will read stale timestamps and start requests concurrently.

### 4.3 Concurrent Concurrency Pool
- You must use a task execution queue or semaphores (like Go channels, Python `asyncio.Queue` or `Semaphore`, Rust `tokio::sync::Semaphore`) to limit the concurrent connections to the `concurrency` setting.
- Ensure that the metadata parsing queue completes (`onIdle` / `Wait()`) before you slice the `pendingSlices` array into download batches.
