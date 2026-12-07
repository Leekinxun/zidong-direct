import { useEffect, useState } from 'react';

export type TransferType = 'upload' | 'download';
export type TransferStatus = 'transferring' | 'queued' | 'paused' | 'failed' | 'completed';

export interface TransferTask {
  id: string;
  name: string;
  type: TransferType;
  connectionName: string;
  status: TransferStatus;
  totalBytes: number;
  transferredBytes: number;
  speedBytesPerSec: number;
  progressPercent: number; // 0 - 100
  startTime: number;
  endTime?: number;
  error?: string;
  // Execution details
  sessionId: string;
  // For uploads
  file?: File;
  uploadPath?: string;
  // For downloads
  downloadPath?: string;
  isDir?: boolean;
  // Callbacks
  onFinished?: () => void;
  // Internal control
  abortFn?: () => void;
  lastProgressTime?: number;
  lastProgressBytes?: number;
}

const MAX_CONCURRENT_TRANSFERS = 2;

class TransferManager {
  private tasks: TransferTask[] = [];
  private listeners = new Set<() => void>();
  private nextId = 1;

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify() {
    this.listeners.forEach((listener) => {
      try {
        listener();
      } catch (err) {
        console.error('TransferManager notification error:', err);
      }
    });
  }

  public getTasks(): TransferTask[] {
    return [...this.tasks];
  }

  public getActiveCount(): number {
    return this.tasks.filter((t) => t.status === 'transferring' || t.status === 'queued').length;
  }

  public getTransferringCount(): number {
    return this.tasks.filter((t) => t.status === 'transferring').length;
  }

  public getTotalProgress(): number {
    const active = this.tasks.filter((t) => t.status === 'transferring');
    if (!active.length) return 0;
    const totalBytes = active.reduce((acc, t) => acc + (t.totalBytes || 1), 0);
    const transferred = active.reduce((acc, t) => acc + t.transferredBytes, 0);
    return Math.min(100, Math.round((transferred / totalBytes) * 100));
  }

  /**
   * Start or queue an upload task
   */
  public startUpload(params: {
    file: File;
    uploadPath: string;
    sessionId: string;
    connectionName: string;
    onFinished?: () => void;
  }): string {
    const relName = (params.file as any).webkitRelativePath || params.file.name;
    const task: TransferTask = {
      id: `task-${Date.now()}-${this.nextId++}`,
      name: relName,
      type: 'upload',
      connectionName: params.connectionName || '远程主机',
      status: 'queued',
      totalBytes: params.file.size,
      transferredBytes: 0,
      speedBytesPerSec: 0,
      progressPercent: 0,
      startTime: Date.now(),
      sessionId: params.sessionId,
      file: params.file,
      uploadPath: params.uploadPath,
      onFinished: params.onFinished,
    };

    this.tasks.unshift(task);
    this.notify();
    this.processQueue();
    return task.id;
  }

  /**
   * Start or queue a download task
   */
  public startDownload(params: {
    itemPath: string;
    itemName: string;
    isDir: boolean;
    totalBytes: number;
    sessionId: string;
    connectionName: string;
    onFinished?: () => void;
  }): string {
    const downloadName = params.isDir ? `${params.itemName}.tar.gz` : params.itemName;
    const task: TransferTask = {
      id: `task-${Date.now()}-${this.nextId++}`,
      name: downloadName,
      type: 'download',
      connectionName: params.connectionName || '远程主机',
      status: 'queued',
      totalBytes: params.totalBytes > 0 ? params.totalBytes : 0,
      transferredBytes: 0,
      speedBytesPerSec: 0,
      progressPercent: 0,
      startTime: Date.now(),
      sessionId: params.sessionId,
      downloadPath: params.itemPath,
      isDir: params.isDir,
      onFinished: params.onFinished,
    };

    this.tasks.unshift(task);
    this.notify();
    this.processQueue();
    return task.id;
  }

  private processQueue() {
    const transferring = this.tasks.filter((t) => t.status === 'transferring');
    if (transferring.length >= MAX_CONCURRENT_TRANSFERS) {
      return;
    }

    const availableSlots = MAX_CONCURRENT_TRANSFERS - transferring.length;
    const queuedTasks = this.tasks.filter((t) => t.status === 'queued').slice(0, availableSlots);

    for (const task of queuedTasks) {
      this.executeTask(task);
    }
  }

  private executeTask(task: TransferTask) {
    task.status = 'transferring';
    task.startTime = Date.now();
    task.lastProgressTime = Date.now();
    task.lastProgressBytes = 0;
    this.notify();

    if (task.type === 'upload') {
      this.executeUpload(task);
    } else {
      this.executeDownload(task);
    }
  }

  private executeUpload(task: TransferTask) {
    if (!task.file || !task.uploadPath || !task.sessionId) {
      task.status = 'failed';
      task.error = '参数不全';
      this.notify();
      this.processQueue();
      return;
    }

    const formData = new FormData();
    formData.append('path', task.uploadPath);
    formData.append('file', task.file, task.name);

    const xhr = new XMLHttpRequest();
    task.abortFn = () => xhr.abort();

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && task.status === 'transferring') {
        const now = Date.now();
        const deltaSec = (now - (task.lastProgressTime || now)) / 1000;
        const deltaBytes = e.loaded - (task.lastProgressBytes || 0);

        if (deltaSec >= 0.25 || e.loaded >= e.total) {
          task.transferredBytes = e.loaded;
          task.totalBytes = e.total;
          task.progressPercent = Math.min(100, Math.round((e.loaded / e.total) * 100));
          if (deltaSec > 0) {
            task.speedBytesPerSec = Math.max(0, Math.round(deltaBytes / deltaSec));
          }
          task.lastProgressTime = now;
          task.lastProgressBytes = e.loaded;
          this.notify();
        }
      }
    };

    xhr.onload = () => {
      task.abortFn = undefined;
      if (xhr.status >= 200 && xhr.status < 300) {
        task.status = 'completed';
        task.transferredBytes = task.totalBytes;
        task.progressPercent = 100;
        task.speedBytesPerSec = 0;
        task.endTime = Date.now();
        try {
          task.onFinished?.();
        } catch {}
      } else {
        task.status = 'failed';
        task.speedBytesPerSec = 0;
        let errMsg = `上传失败（HTTP ${xhr.status}）`;
        try {
          const payload = JSON.parse(xhr.responseText);
          if (payload?.message) errMsg = payload.message;
        } catch {}
        task.error = errMsg;
      }
      this.notify();
      this.processQueue();
    };

    xhr.onerror = () => {
      task.abortFn = undefined;
      if (task.status === 'transferring') {
        task.status = 'failed';
        task.error = '网络传输错误';
        task.speedBytesPerSec = 0;
        this.notify();
        this.processQueue();
      }
    };

    xhr.onabort = () => {
      task.abortFn = undefined;
      // if not paused, mark failed or cancelled
      if (task.status === 'transferring') {
        task.status = 'paused';
        task.speedBytesPerSec = 0;
        this.notify();
        this.processQueue();
      }
    };

    xhr.open('POST', `/api/terminal/sessions/${encodeURIComponent(task.sessionId)}/sftp/upload`, true);
    xhr.send(formData);
  }

  private executeDownload(task: TransferTask) {
    if (!task.downloadPath || !task.sessionId) {
      task.status = 'failed';
      task.error = '参数不全';
      this.notify();
      this.processQueue();
      return;
    }

    const controller = new AbortController();
    task.abortFn = () => controller.abort();

    (async () => {
      try {
        const url = `/api/terminal/sessions/${encodeURIComponent(task.sessionId)}/sftp/download?path=${encodeURIComponent(
          task.downloadPath!,
        )}`;
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) {
          const payload = (await res.json().catch(() => null)) as { message?: string } | null;
          throw new Error(payload?.message || `下载失败（HTTP ${res.status}）`);
        }

        const contentLengthHeader = res.headers.get('content-length');
        if (contentLengthHeader) {
          const parsed = parseInt(contentLengthHeader, 10);
          if (!isNaN(parsed) && parsed > 0) {
            task.totalBytes = parsed;
          }
        }

        if (!res.body) {
          throw new Error('无法读取响应流');
        }

        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let loaded = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            loaded += value.length;
            task.transferredBytes = loaded;

            const now = Date.now();
            const deltaSec = (now - (task.lastProgressTime || now)) / 1000;
            const deltaBytes = loaded - (task.lastProgressBytes || 0);

            if (task.totalBytes > 0) {
              task.progressPercent = Math.min(100, Math.round((loaded / task.totalBytes) * 100));
            }

            if (deltaSec >= 0.25) {
              if (deltaSec > 0) {
                task.speedBytesPerSec = Math.max(0, Math.round(deltaBytes / deltaSec));
              }
              task.lastProgressTime = now;
              task.lastProgressBytes = loaded;
              this.notify();
            }
          }
        }

        task.abortFn = undefined;
        task.status = 'completed';
        task.transferredBytes = loaded;
        task.progressPercent = 100;
        task.speedBytesPerSec = 0;
        task.endTime = Date.now();

        // Assemble and trigger browser save
        const blob = new Blob(chunks as unknown as BlobPart[]);
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = task.name;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);

        try {
          task.onFinished?.();
        } catch {}
      } catch (err: any) {
        task.abortFn = undefined;
        if (err.name === 'AbortError') {
          if (task.status === 'transferring') {
            task.status = 'paused';
            task.speedBytesPerSec = 0;
          }
        } else {
          task.status = 'failed';
          task.error = err instanceof Error ? err.message : String(err);
          task.speedBytesPerSec = 0;
        }
      } finally {
        this.notify();
        this.processQueue();
      }
    })();
  }

  public pauseTask(id: string) {
    const task = this.tasks.find((t) => t.id === id);
    if (!task) return;
    if (task.status === 'transferring') {
      task.status = 'paused';
      task.abortFn?.();
      task.speedBytesPerSec = 0;
    } else if (task.status === 'queued') {
      task.status = 'paused';
    }
    this.notify();
    this.processQueue();
  }

  public resumeTask(id: string) {
    const task = this.tasks.find((t) => t.id === id);
    if (!task) return;
    if (task.status === 'paused' || task.status === 'failed') {
      task.status = 'queued';
      task.error = undefined;
    }
    this.notify();
    this.processQueue();
  }

  public pauseAll() {
    this.tasks.forEach((t) => {
      if (t.status === 'transferring') {
        t.status = 'paused';
        t.abortFn?.();
        t.speedBytesPerSec = 0;
      } else if (t.status === 'queued') {
        t.status = 'paused';
      }
    });
    this.notify();
    this.processQueue();
  }

  public resumeAll() {
    this.tasks.forEach((t) => {
      if (t.status === 'paused') {
        t.status = 'queued';
      }
    });
    this.notify();
    this.processQueue();
  }

  public cancelTask(id: string) {
    const idx = this.tasks.findIndex((t) => t.id === id);
    if (idx === -1) return;
    const task = this.tasks[idx];
    if (task.status === 'transferring') {
      task.abortFn?.();
    }
    this.tasks.splice(idx, 1);
    this.notify();
    this.processQueue();
  }

  public clearTasks(statusFilter?: 'completed' | 'failed' | 'all') {
    if (!statusFilter || statusFilter === 'all') {
      this.tasks = this.tasks.filter((t) => t.status === 'transferring' || t.status === 'queued');
    } else if (statusFilter === 'completed') {
      this.tasks = this.tasks.filter((t) => t.status !== 'completed');
    } else if (statusFilter === 'failed') {
      this.tasks = this.tasks.filter((t) => t.status !== 'failed');
    }
    this.notify();
  }
}

export const transferManager = new TransferManager();

export function useTransferTasks() {
  const [tasks, setTasks] = useState<TransferTask[]>(() => transferManager.getTasks());

  useEffect(() => {
    const unsub = transferManager.subscribe(() => {
      setTasks(transferManager.getTasks());
    });
    return unsub;
  }, []);

  return tasks;
}
