// Chrome LNA：HTTPS 页访问 http://127.0.0.1 时，*每一次* fetch / axios 都必须声明
// `targetAddressSpace: 'loopback'`。只给授权探测带上不够 —— 授权成功后生图/生视频若仍走
// 裸 XHR 或裸 fetch，会被混合内容策略卡住，画布表现就是「按钮没了，却一直读秒」。
//
// 这里在应用启动时打一次补丁，收口所有业务请求，避免每个调用点漏改。

import axios from "axios";

import { axiosLoopbackTransport, loopbackFetchInit } from "@/lib/local-network-access";

function isLoopbackUrl(raw: string): boolean {
    try {
        const host = new URL(raw, typeof window !== "undefined" ? window.location.href : "http://localhost")
            .hostname.replace(/^\[|\]$/g, "")
            .toLowerCase();
        return host === "localhost" || host === "::1" || host.endsWith(".localhost") || /^127\./.test(host);
    } catch {
        return false;
    }
}

function requestUrl(input: RequestInfo | URL): string {
    if (typeof input === "string") return input;
    if (input instanceof URL) return input.href;
    return input.url;
}

export function installLoopbackNetworkPatches() {
    if (typeof window === "undefined") return;
    const marker = window as Window & { __atelierLoopbackPatched?: boolean };
    if (marker.__atelierLoopbackPatched) return;
    marker.__atelierLoopbackPatched = true;

    const nativeFetch = window.fetch.bind(window);
    window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url = requestUrl(input);
        if (!isLoopbackUrl(url)) return nativeFetch(input, init);

        if (input instanceof Request) {
            const merged = loopbackFetchInit({
                method: init?.method ?? input.method,
                headers: init?.headers ?? input.headers,
                body: init?.body ?? input.body,
                mode: init?.mode ?? input.mode,
                credentials: init?.credentials ?? input.credentials,
                cache: init?.cache ?? input.cache,
                redirect: init?.redirect ?? input.redirect,
                referrer: init?.referrer ?? input.referrer,
                integrity: init?.integrity ?? input.integrity,
                signal: init?.signal ?? input.signal,
                ...(input.body || init?.body ? ({ duplex: "half" } as RequestInit) : {}),
                ...init,
            });
            return nativeFetch(input.url, merged);
        }

        return nativeFetch(input, loopbackFetchInit(init || {}));
    };

    axios.interceptors.request.use((config) => {
        try {
            const full = axios.getUri(config);
            const transport = axiosLoopbackTransport(full);
            if (!("adapter" in transport)) return config;
            config.adapter = transport.adapter;
            const current = (config as { fetchOptions?: Record<string, unknown> }).fetchOptions || {};
            (config as { fetchOptions?: Record<string, unknown> }).fetchOptions = {
                ...current,
                ...transport.fetchOptions,
            };
        } catch {
            // URL 拼不出来就别改适配器，留给调用方原样失败。
        }
        return config;
    });
}
