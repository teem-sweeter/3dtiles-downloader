import { jest } from '@jest/globals';
import TilesetDownloader from '../downloader.js';
import fs from 'fs-extra';
import path from 'path';

describe('TilesetDownloader', () => {
    let downloader;

    beforeEach(() => {
        downloader = new TilesetDownloader({
            outputDir: './test_output',
            concurrency: 5,
            rootBaseUrl: 'https://example.com/model/202406/1803952985718390785/b3dm'
        });
    });

    afterEach(async () => {
        // 清理测试输出目录
        if (await fs.pathExists('./test_output')) {
            await fs.remove('./test_output');
        }
    });

    test('should create instance with default options', () => {
        const defaultDownloader = new TilesetDownloader();
        expect(defaultDownloader.outputDir).toBe('./downloaded_tiles');
        expect(defaultDownloader.concurrency).toBe(10);
        expect(defaultDownloader.batchSize).toBe(5);
        expect(defaultDownloader.interval).toBe(100);
    });

    test('should create instance with custom options', () => {
        const customDownloader = new TilesetDownloader({
            batchSize: 20,
            interval: 500
        });
        expect(customDownloader.batchSize).toBe(20);
        expect(customDownloader.interval).toBe(500);
    });

    test('should clean URI correctly', () => {
        expect(downloader.cleanUri('./tiles/texture.b3dm')).toBe('tiles/texture.b3dm');
        expect(downloader.cleanUri('/tiles/texture.b3dm')).toBe('tiles/texture.b3dm');
        expect(downloader.cleanUri('tiles/texture.b3dm')).toBe('tiles/texture.b3dm');
    });

    test('should handle content with uri by pushing to pendingSlices', async () => {
        const content = { uri: './tiles/model.b3dm' };
        
        await downloader.handleContent(content);
        
        expect(downloader.pendingSlices.length).toBe(1);
        expect(downloader.pendingSlices[0].normalizedPath).toBe('tiles/model.b3dm');
        expect(downloader.pendingSlices[0].remoteUrl).toBe('https://example.com/model/202406/1803952985718390785/b3dm/tiles/model.b3dm');
    });

    test('should handle content with url by pushing to pendingSlices', async () => {
        const content = { url: './tiles/model.b3dm' };
        
        await downloader.handleContent(content);
        
        expect(downloader.pendingSlices.length).toBe(1);
        expect(downloader.pendingSlices[0].normalizedPath).toBe('tiles/model.b3dm');
        expect(downloader.pendingSlices[0].remoteUrl).toBe('https://example.com/model/202406/1803952985718390785/b3dm/tiles/model.b3dm');
    });

    test('should handle sub-tileset JSON by adding to queue', async () => {
        const content = { uri: './tiles/sub-tileset.json' };
        downloader.queue.add = jest.fn();
        
        await downloader.handleContent(content);
        
        expect(downloader.queue.add).toHaveBeenCalled();
    });

    test('should throttle correctly and stagger request times', async () => {
        downloader.interval = 100;
        downloader.lastRequestTime = Date.now();
        
        const start = Date.now();
        await downloader.throttle();
        const elapsed = Date.now() - start;
        
        // Because lastRequestTime was set to now, throttle should delay for around 100ms
        expect(elapsed).toBeGreaterThanOrEqual(80); // 80ms to allow some timer inaccuracy
    });

    test('should skip already downloaded files', async () => {
        downloader.downloadedFiles.add('tiles/texture.b3dm');
        
        // This should not throw an error
        await downloader.downloadFile('tiles/texture.b3dm', 'https://example.com/tiles/texture.b3dm');
    });

    test('should resolve relative paths (such as ../../) correctly in URL constructor', () => {
        const baseUrlWithSlash = downloader.rootBaseUrl.endsWith('/') ? downloader.rootBaseUrl : `${downloader.rootBaseUrl}/`;
        
        const relativePath = '../../Tile_+005_+004/Tile_L21_0uuuu200.b3dm';
        const resolvedUrl = new URL(relativePath, baseUrlWithSlash).toString();
        
        expect(resolvedUrl).toBe('https://example.com/model/202406/Tile_+005_+004/Tile_L21_0uuuu200.b3dm');
    });
});