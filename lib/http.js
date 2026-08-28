'use strict';

const https = require('node:https');

function httpGetJson(url, headers, timeoutMs = 12000) {
    return new Promise((resolve, reject) => {
        const request = https.request(url, { method: 'GET', headers }, (response) => {
            let body = '';
            response.setEncoding('utf8');

            response.on('data', (chunk) => {
                body += chunk;
                if (body.length > 2_000_000) {
                    request.destroy(new Error('response too large'));
                }
            });

            response.on('end', () => {
                let json = null;
                try {
                    json = body ? JSON.parse(body) : null;
                } catch {
                    /* non-JSON body stays null */
                }
                resolve({ status: response.statusCode || 0, json });
            });
        });

        request.setTimeout(timeoutMs, () => request.destroy(new Error('request timed out')));
        request.on('error', reject);
        request.end();
    });
}

function sessionCookieValue(token) {
    const raw = String(token || '').trim();
    if (!raw) {
        return '';
    }
    if (raw.includes('%3A') || raw.includes('%3a')) {
        return raw;
    }
    return encodeURIComponent(raw);
}

function requestHeaders(token) {
    const headers = {
        Accept: 'application/json',
        Cookie: `WorkosCursorSessionToken=${sessionCookieValue(token)}`,
        Origin: 'https://cursor.com',
        Referer: 'https://cursor.com/dashboard',
        'User-Agent': 'Mozilla/5.0 (compatible; cursor-usage-statusbar)',
    };

    if (!token.includes('::') && !token.includes('%3A') && !token.includes('%3a')) {
        headers.Authorization = `Bearer ${token}`;
    }

    return headers;
}

module.exports = {
    httpGetJson,
    requestHeaders,
    sessionCookieValue,
};
