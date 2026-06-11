import axios from 'axios';
import fs from 'fs-extra';
import path from 'path';
import { URL } from 'url';
import PQueue from 'p-queue';

class TilesetDownloader {
    constructor(options = {}) {
        this.rootBaseUrl = options.rootBaseUrl || '';
        this.baseUrl = this.rootBaseUrl; // 保留供向后兼容
        this.outputDir = options.outputDir || './downloaded_tiles';
        this.concurrency = options.concurrency || 10;
        this.retries = options.retries || 3;
        this.timeout = options.timeout || 30000;
        this.batchSize = options.batchSize !== undefined ? options.batchSize : 5;
        this.interval = options.interval !== undefined ? options.interval : 100;
        this.lastRequestTime = 0;
        this.pendingSlices = [];
        this.queue = new PQueue({ concurrency: this.concurrency });
        this.downloadedFiles = new Set();
        this.allExpectedFiles = new Set();
        this.expectedFileUrls = new Map();
    }

    /**
     * 控制下载频率的节流方法
     */
    throttle() {
        if (!this.interval || this.interval <= 0) return Promise.resolve();
        const now = Date.now();
        let delay = 0;
        if (now - this.lastRequestTime < this.interval) {
            const nextRequestTime = this.lastRequestTime + this.interval;
            delay = nextRequestTime - now;
            this.lastRequestTime = nextRequestTime;
        } else {
            this.lastRequestTime = now;
        }
        
        if (delay > 0) {
            return new Promise(resolve => setTimeout(resolve, delay));
        }
        return Promise.resolve();
    }

    /**
     * 开始下载入口
     * @param {string} tilesetUrl 远程 tileset.json 的完整 URL
     */
    async start(tilesetUrl) {
        const parsedUrl = new URL(tilesetUrl);
        this.rootBaseUrl = parsedUrl.origin + path.posix.dirname(parsedUrl.pathname);
        this.baseUrl = this.rootBaseUrl;
        
        // 保留tileset.json的签名用于下载
        this.tilesetSign = parsedUrl.search || '';
        
        console.log(`[Start] 开始下载 3D Tiles, Base URL: ${this.rootBaseUrl}`);
        
        // 1. 下载主 tileset.json
        const mainTilesetPath = 'tileset.json';
        this.allExpectedFiles.add(mainTilesetPath);
        this.expectedFileUrls.set(mainTilesetPath, tilesetUrl);
        await this.downloadFile(mainTilesetPath, tilesetUrl);
        
        // 2. 解析并递归下载子分片
        const localTilesetJson = path.join(this.outputDir, mainTilesetPath);
        const tilesetData = await fs.readJson(localTilesetJson);
        
        await this.parseNode(tilesetData.root, '', this.rootBaseUrl);
        
        // 等待队列中所有子 tileset 下载和解析任务结束
        await this.queue.onIdle();
        
        console.log(`\n[Info] 解析完成。共发现 ${this.pendingSlices.length} 个切片文件。`);
        
        if (this.batchSize > 0) {
            console.log(`[Info] 启用分批下载，每批数量: ${this.batchSize}`);
            const totalSlices = this.pendingSlices.length;
            for (let i = 0; i < totalSlices; i += this.batchSize) {
                const batchIndex = Math.floor(i / this.batchSize) + 1;
                const totalBatches = Math.ceil(totalSlices / this.batchSize);
                console.log(`\n--- 开始下载第 ${batchIndex}/${totalBatches} 批分片 ---`);
                
                const batch = this.pendingSlices.slice(i, i + this.batchSize);
                
                // 将当前批次的文件加入 queue
                for (const slice of batch) {
                    this.queue.add(() => this.downloadFile(slice.normalizedPath, slice.remoteUrl, 3));
                }
                
                // 等待当前批次下载完成
                await this.queue.onIdle();
            }
        } else {
            // 不分批，直接全部加入 queue
            for (const slice of this.pendingSlices) {
                this.queue.add(() => this.downloadFile(slice.normalizedPath, slice.remoteUrl, 3));
            }
            await this.queue.onIdle();
        }
        
        // 3. 验证所有分片是否完整
        await this.verifyAndRetry();
    }

    /**
     * 递归解析 Tileset 节点
     */
    async parseNode(node, baseDir = '', currentBaseUrl = this.rootBaseUrl) {
        if (!node) return;

        // 1. 处理当前节点的 content (3D Tiles 1.0)
        if (node.content) {
            await this.handleContent(node.content, baseDir, currentBaseUrl);
        }

        // 2. 处理 3D Tiles 1.1 的多 content 情况 (contents 数组)
        if (node.contents && Array.isArray(node.contents)) {
            for (const content of node.contents) {
                await this.handleContent(content, baseDir, currentBaseUrl);
            }
        }

        // 3. 处理隐式瓦片扩展 (Implicit Tiling)
        if (node.extensions && node.extensions['3D_implicit_tiling']) {
            await this.handleImplicitTiling(node.extensions['3D_implicit_tiling']);
        }

        // 4. 递归遍历显式子节点 (Children)
        if (node.children && Array.isArray(node.children)) {
            for (const child of node.children) {
                await this.parseNode(child, baseDir, currentBaseUrl);
            }
        }
    }

    /**
     * 处理具体的 content 资源
     */
    async handleContent(content, baseDir = '', currentBaseUrl = this.rootBaseUrl) {
        const uri = content.uri || content.url;
        if (!uri) return;

        // 过滤掉绝对路径或带有 schema 的异常链接，统一转为相对路径
        const relativePath = this.cleanUri(uri);
        const cleanUri = relativePath.split('?')[0];
        const rawPath = baseDir ? baseDir + '/' + cleanUri : cleanUri;
        const normalizedPath = path.posix.normalize(rawPath);

        const baseUrlWithSlash = currentBaseUrl.endsWith('/') ? currentBaseUrl : `${currentBaseUrl}/`;
        const remoteUrl = new URL(relativePath, baseUrlWithSlash).toString();

        // 如果是外部嵌套 of 子 tileset.json
        if (relativePath.endsWith('.json')) {
            if (!this.allExpectedFiles.has(normalizedPath)) {
                this.allExpectedFiles.add(normalizedPath);
                this.expectedFileUrls.set(normalizedPath, remoteUrl);
                await this.queue.add(() => this.downloadSubTileset(relativePath, currentBaseUrl));
            }
        } else {
            // 普通切片文件 (.b3dm, .cmpt, .pnts 等)
            if (!this.allExpectedFiles.has(normalizedPath)) {
                this.allExpectedFiles.add(normalizedPath);
                this.expectedFileUrls.set(normalizedPath, remoteUrl);
                this.pendingSlices.push({ normalizedPath, remoteUrl });
            }
        }
    }

    /**
     * 下载并解析外部嵌套的子 Tileset
     */
    async downloadSubTileset(relativePath, parentBaseUrl) {
        const baseUrlWithSlash = parentBaseUrl.endsWith('/') ? parentBaseUrl : `${parentBaseUrl}/`;
        let remoteUrl = new URL(relativePath, baseUrlWithSlash).toString();
        
        if (this.tilesetSign) {
            remoteUrl += this.tilesetSign;
        }

        const normalizedPath = path.posix.normalize(relativePath.split('?')[0]);
        await this.downloadFile(normalizedPath, remoteUrl);
        
        const localJsonPath = path.join(this.outputDir, normalizedPath);
        
        try {
            const subTilesetData = await fs.readJson(localJsonPath);
            const childDir = path.posix.dirname(relativePath);
            
            // 计算子 tileset 对应的 baseUrl
            const subTilesetAbsoluteUrl = new URL(relativePath, baseUrlWithSlash).toString();
            const nextBaseUrl = subTilesetAbsoluteUrl.substring(0, subTilesetAbsoluteUrl.lastIndexOf('/'));
            
            await this.parseNode(subTilesetData.root, childDir, nextBaseUrl);
        } catch (err) {
            console.error(`[Error] 解析子 tileset 失败: ${relativePath}`, err.message);
        }
    }

    /**
     * 核心下载动作（带重试机制）
     */
    async downloadFile(normalizedPath, remoteUrl, retries = null) {
        if (retries === null) retries = this.retries;
        const destPath = path.join(this.outputDir, normalizedPath);

        if (this.downloadedFiles.has(normalizedPath)) return;
        this.downloadedFiles.add(normalizedPath);

        try {
            // 断点续传：检查本地文件是否已存在且大小大于0
            if (await fs.pathExists(destPath)) {
                const stat = await fs.stat(destPath);
                if (stat.size > 0) {
                    console.log(`[Skip] 文件已存在: ${destPath}`);
                    return;
                }
            }

            // 确保本地目录存在
            await fs.ensureDir(path.dirname(destPath));

            // 频率限制控制
            await this.throttle();

            console.log(`[Downloading] ${remoteUrl} -> ${destPath}`);
            
            const response = await axios({
                method: 'get',
                url: remoteUrl,
                responseType: 'stream',
                timeout: this.timeout
            });

            const writer = fs.createWriteStream(destPath);
            response.data.pipe(writer);

            return new Promise((resolve, reject) => {
                writer.on('finish', resolve);
                writer.on('error', reject);
            });
        } catch (error) {
            this.downloadedFiles.delete(normalizedPath);
            if (retries > 0) {
                console.warn(`[Retry] 下载失败，正在重试 (${retries} 次剩余): ${normalizedPath}. 错误: ${error.message}`);
                return this.downloadFile(normalizedPath, remoteUrl, retries - 1);
            } else {
                console.error(`[Failed] 彻底下载失败: ${normalizedPath}. 错误: ${error.message}`);
            }
        }
    }

    /**
     * 验证所有分片是否完整，缺失的重新下载
     */
    async verifyAndRetry() {
        console.log('\n[Verify] 开始验证分片完整性...');
        
        const missingFiles = [];
        
        for (const expectedPath of this.allExpectedFiles) {
            const localPath = path.join(this.outputDir, expectedPath);
            try {
                if (!await fs.pathExists(localPath)) {
                    missingFiles.push(expectedPath);
                } else {
                    const stat = await fs.stat(localPath);
                    if (stat.size === 0) {
                        missingFiles.push(expectedPath);
                    }
                }
            } catch (err) {
                missingFiles.push(expectedPath);
            }
        }
        
        console.log(`[Verify] 期望文件数: ${this.allExpectedFiles.size}, 缺失文件数: ${missingFiles.length}`);
        
        if (missingFiles.length === 0) {
            console.log('[Success] 所有模型分片下载完成！');
            return;
          }
        
        // 重新下载缺失的文件
        console.log(`[Retry] 开始重新下载 ${missingFiles.length} 个缺失文件...`);
        
        const failedFiles = [];
        
        for (const missingPath of missingFiles) {
            try {
                const remoteUrl = this.expectedFileUrls.get(missingPath);
                if (!remoteUrl) {
                    failedFiles.push({ path: missingPath, error: '无法找到下载链接' });
                    console.error(`[Failed] 彻底下载失败: ${missingPath}. 错误: 无法找到对应的下载链接`);
                    continue;
                }
                
                const localPath = path.join(this.outputDir, missingPath);
                await fs.ensureDir(path.dirname(localPath));
                
                await this.throttle();
                console.log(`[Retry] 重新下载 URL: ${remoteUrl} -> ${localPath}`);
                
                const response = await axios({
                    method: 'get',
                    url: remoteUrl,
                    responseType: 'stream',
                    timeout: this.timeout
                });
                
                const writer = fs.createWriteStream(localPath);
                response.data.pipe(writer);
                
                await new Promise((resolve, reject) => {
                    writer.on('finish', resolve);
                    writer.on('error', reject);
                });
                
                // 验证下载的文件
                const stat = await fs.stat(localPath);
                if (stat.size === 0) {
                    failedFiles.push({ path: missingPath, error: '文件大小为0' });
                } else {
                    console.log(`[OK] ${missingPath} (${stat.size} bytes)`);
                }
            } catch (err) {
                failedFiles.push({ path: missingPath, error: err.message });
                console.error(`[Failed] ${missingPath}: ${err.message}`);
            }
        }
        
        // 打印最终结果
        console.log('\n========== 下载完成报告 ==========');
        console.log(`总文件数: ${this.allExpectedFiles.size}`);
        console.log(`成功下载: ${this.allExpectedFiles.size - failedFiles.length}`);
        console.log(`失败文件: ${failedFiles.length}`);
        
        if (failedFiles.length > 0) {
            console.log('\n[Failed] 以下文件下载失败:');
            for (const f of failedFiles) {
                console.log(`  - ${f.path}: ${f.error}`);
            }
        }
        
        console.log('==================================\n');
    }

    /**
     * 针对 3D Tiles Next 隐式瓦片的扩展处理 (选填)
     */
    async handleImplicitTiling(implicitExtension) {
        console.log('[Info] 检测到隐式瓦片扩展，需根据 template 规则及 subtree 描述文件建立循环下载，此处建议根据实际数据补充解包逻辑。');
    }

    cleanUri(uri) {
        return uri.replace(/^\.\//, '').replace(/^\//, '');
    }
}

export default TilesetDownloader;