# 3D Tiles 下载器 - 实现文档

## 概述

本文档详细描述 3D Tiles 下载器的实现逻辑，便于迁移到其他编程语言。

## 核心概念

### 3D Tiles 结构

3D Tiles 是 Cesium 定义的 3D 数据格式，采用树状层级结构：

```
tileset.json (根节点)
├── root
│   ├── content: { uri: "model.b3dm" }        # 3D Tiles 1.0
│   ├── contents: [{ uri: "a.pnts" }, ...]    # 3D Tiles 1.1
│   └── children:                              # 子节点递归
│       ├── content: { uri: "child.json" }     # 外部子 tileset
│       └── content: { uri: "tile.b3dm" }      # 分片文件
```

### 支持的文件类型

| 扩展名 | 说明 |
|--------|------|
| `.b3dm` | Batched 3D Model |
| `.i3dm` | Instanced 3D Model |
| `.pnts` | Point Cloud |
| `.cmpt` | Composite |
| `.vctr` | Vector |
| `.json` | 子 tileset |

### 路径解析规则

1. **相对路径**：相对于当前 `tileset.json` 的位置
2. **`../` 上级路径**：向上一级目录
3. **绝对路径**：以 `http://` 或 `https://` 开头，直接使用

## 算法流程

### 主流程

```
1. 解析输入 URL，提取 baseUrl 和查询参数
2. 下载主 tileset.json（可能需要签名）
3. 解析 tileset.json 的 root 节点
4. 递归遍历所有节点，收集 content 引用
5. 并发下载所有分片文件
6. 验证所有文件完整性
7. 重试下载缺失的文件
8. 输出下载报告
```

### 递归解析算法

```
function parseNode(node, baseDir):
    // 处理当前节点的 content
    if node.content:
        handleContent(node.content, baseDir)
    
    // 处理 3D Tiles 1.1 的多 content
    if node.contents is array:
        for each content in node.contents:
            handleContent(content, baseDir)
    
    // 处理隐式瓦片扩展（如果需要）
    if node.extensions has '3D_implicit_tiling':
        handleImplicitTiling(node.extensions['3D_implicit_tiling'])
    
    // 递归处理子节点
    if node.children is array:
        for each child in node.children:
            parseNode(child, baseDir)
```

### 内容处理

```
function handleContent(content, baseDir):
    uri = content.uri or content.url
    if uri is empty: return
    
    relativePath = cleanUri(uri)
    
    if relativePath ends with '.json':
        // 外部子 tileset，需要下载并递归解析
        queue.add(() => downloadSubTileset(relativePath))
    else:
        // 普通分片文件
        queue.add(() => downloadFile(relativePath, baseDir))
```

### 子 Tileset 处理

```
function downloadSubTileset(relativePath):
    downloadFile(relativePath)
    
    localJsonPath = outputDir + '/' + normalize(relativePath)
    subTilesetData = readJson(localJsonPath)
    
    // 保存并更新 baseUrl
    previousBaseUrl = baseUrl
    childDir = dirname(relativePath)
    baseUrl = baseUrl + '/' + childDir
    
    // 传递子目录用于正确解析相对路径
    parseNode(subTilesetData.root, childDir)
    
    // 恢复 baseUrl
    baseUrl = previousBaseUrl
```

### 路径规范化

**关键问题**：子 tileset 中的相对路径需要正确解析。

例如，子 tileset 位于 `top/Level_18/child.json`，引用 `../../Tile/tile.b3dm`：
- 远程 URL：`baseUrl/top/Level_18/../../Tile/tile.b3dm` → 服务器自动解析
- 本地路径：需要规范化 `top/Level_18/../../Tile/tile.b3dm` → `Tile/tile.b3dm`

```
function getNormalizedPath(relativePath, baseDir):
    cleanUri = removeQueryParams(relativePath)
    rawPath = baseDir ? baseDir + '/' + cleanUri : cleanUri
    return posix.normalize(rawPath)  // 处理 ../
```

### URL 构建

```
function buildRemoteUrl(relativePath):
    remoteUrl = baseUrl + '/' + relativePath
    
    // 主 tileset.json 可能需要签名
    if relativePath == 'tileset.json' and tilesetSign:
        remoteUrl += tilesetSign
    
    return remoteUrl
```

## 下载机制

### 并发控制

使用队列限制同时下载数量，避免：
- 服务器封禁 IP
- 内存溢出

```
queue = PQueue({ concurrency: 10 })
queue.add(() => downloadFile(path))
```

### 断点续传

```
function downloadFile(path):
    // 检查本地文件是否已存在
    if file.exists(path) and file.size(path) > 0:
        skip  // 跳过已下载的文件
    
    // 下载并写入
    response = http.get(remoteUrl)
    writeFile(path, response.body)
```

### 重试机制

```
function downloadFile(path, retries = 3):
    try:
        download(path)
    catch error:
        if retries > 0:
            downloadFile(path, retries - 1)
        else:
            log error
```

### 超时控制

每个文件下载设置超时时间（默认 30 秒），避免单个文件卡住整个流程。

## 验证机制

### 完整性检查

```
function verifyAndRetry():
    // 收集所有期望存在的文件
    expectedFiles = getAllExpectedFiles()
    
    // 检查每个文件
    missingFiles = []
    for each file in expectedFiles:
        if not file.exists(file) or file.size(file) == 0:
            missingFiles.add(file)
    
    // 重试下载缺失文件
    for each file in missingFiles:
        downloadFile(file, retries=1)
    
    // 输出报告
    printSummary(total, success, failed)
```

## 错误处理

### 常见错误

| 错误码 | 说明 | 处理方式 |
|--------|------|----------|
| 403 | 权限不足 | 检查签名是否有效 |
| 404 | 文件不存在 | 记录并跳过 |
| ENOTFOUND | 域名不存在 | 检查 URL |
| ETIMEDOUT | 连接超时 | 重试 |
| ECONNRESET | 连接被重置 | 重试 |

### 错误日志格式

```
[Error] 解析子 tileset 失败: path/to/child.json ENOENT
[Failed] 彻底下载失败: path/to/file.b3dm Request failed with status code 403
[Retry] 下载失败，正在重试 (2 次剩余): path/to/file.b3dm
```

## 数据结构

### TilesetDownloader 类

```typescript
class TilesetDownloader {
    baseUrl: string           // 远程基础 URL
    outputDir: string         // 本地输出目录
    concurrency: number       // 并发下载数
    retries: number           // 重试次数
    timeout: number           // 超时时间 (ms)
    tilesetSign: string       // tileset.json 的签名参数
    downloadedFiles: Set      // 已下载文件集合（去重）
    allExpectedFiles: Set     // 所有期望存在的文件
}
```

### 方法列表

| 方法 | 说明 |
|------|------|
| `start(url)` | 开始下载入口 |
| `parseNode(node, baseDir)` | 递归解析节点 |
| `handleContent(content, baseDir)` | 处理 content 引用 |
| `downloadSubTileset(path)` | 下载并解析子 tileset |
| `downloadFile(path, retries, baseDir)` | 下载单个文件 |
| `verifyAndRetry()` | 验证并重试缺失文件 |
| `cleanUri(uri)` | 清理 URI 前缀 |

## 迁移到其他语言

### 依赖映射

| Node.js | Python | Go | Java |
|---------|--------|-----|------|
| axios | requests/httpx | net/http | OkHttp/HttpClient |
| fs-extra | pathlib + shutil | os | java.nio.file |
| p-queue | asyncio.Semaphore | goroutine + chan | ExecutorService |
| URL | urllib.parse | net/url | java.net.URL |

### 关键实现点

1. **异步并发**：使用语言原生的异步机制或线程池
2. **路径处理**：注意 POSIX 路径分隔符 `/`
3. **流式下载**：大文件需要流式写入，避免内存溢出
4. **JSON 解析**：支持嵌套的 JSON 结构

### 测试用例

```javascript
// 测试路径规范化
assert(normalize("top/Level_18/../../Tile/tile.b3dm") === "Tile/tile.b3dm")

// 测试 URL 构建
assert(buildUrl(".../b3dm", "file.b3dm") === ".../b3dm/file.b3dm")

// 测试去重
downloadedFiles.add("a.b3dm")
assert(downloadFile("a.b3dm") === skipped)
```

## 性能优化

1. **并发控制**：默认 10 并发，可根据带宽调整
2. **断点续传**：跳过已下载文件
3. **去重机制**：避免重复下载相同文件
4. **流式写入**：避免内存溢出
5. **超时控制**：避免单个文件卡住

## 安全考虑

1. **签名传递**：只对主 tileset.json 传递签名
2. **路径验证**：防止路径穿越攻击
3. **超时设置**：避免长时间占用连接