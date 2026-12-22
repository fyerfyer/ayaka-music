import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertSafeFetchUrl, isPublicIpAddress, type ResolvedAddress } from './safety.js';

const publicLookup = async (): Promise<ResolvedAddress[]> => [
  { address: '93.184.216.34', family: 4 },
];

test('isPublicIpAddress：IPv4 公网地址允许，私有/回环/保留/组播段拒绝', () => {
  for (const ip of [
    '8.8.8.8',
    '1.1.1.1',
    '9.255.255.255',
    '172.32.0.1',
    '203.0.114.1',
    '198.51.101.1',
  ]) {
    assert.equal(isPublicIpAddress(ip), true, `应允许公网 IPv4 ${ip}`);
  }

  for (const ip of [
    '0.0.0.0',
    '0.255.255.255',
    '10.0.0.0',
    '10.1.2.3',
    '100.64.0.1',
    '100.127.255.255',
    '127.0.0.1',
    '127.255.255.255',
    '169.254.1.1',
    '172.16.0.1',
    '172.31.255.255',
    '192.0.0.1',
    '192.0.2.1',
    '192.168.1.1',
    '198.18.0.1',
    '198.19.255.255',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '239.255.255.255',
    '240.0.0.1',
    '255.255.255.255',
  ]) {
    assert.equal(isPublicIpAddress(ip), false, `应拒绝私有/保留 IPv4 ${ip}`);
  }

  for (const notIp of ['', 'example.com', '999.1.1.1', '1.2.3', '010.0.0.1', '[::1]']) {
    assert.equal(isPublicIpAddress(notIp), false, `非法地址应返回 false: ${notIp}`);
  }
});

test('isPublicIpAddress：IPv6 处理压缩写法、环回/ULA/链路本地/映射 IPv4', () => {
  for (const ip of [
    '2001:4860:4860::8888',
    '2001:4860:4860:0:0:0:0:8844',
    '2606:4700:4700::1111',
    '2a00:1450:4001:81b::200e',
    '::ffff:8.8.8.8',
  ]) {
    assert.equal(isPublicIpAddress(ip), true, `应允许公网 IPv6 ${ip}`);
  }

  for (const ip of [
    '::',
    '::1',
    '0:0:0:0:0:0:0:1',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    'febf::1',
    'fec0::1',
    'ff02::1',
    '2001:db8::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '::ffff:7f00:1',
    '0:0:0:0:0:ffff:7f00:1',
    '::127.0.0.1',
    '2001::1',
    '2002:7f00:1::1',
    '64:ff9b::7f00:1',
    '100::1',
    '2001:2::1',
  ]) {
    assert.equal(isPublicIpAddress(ip), false, `应拒绝非公网 IPv6 ${ip}`);
  }

  for (const notIp of ['', 'example.com', '[2001:4860:4860::8888]', 'fe80::1%lo']) {
    assert.equal(isPublicIpAddress(notIp), false, `非法 IPv6 应返回 false: ${notIp}`);
  }
});

test('assertSafeFetchUrl：允许公网 http/https，域名经注入 lookup 校验并返回地址', async () => {
  const calls: string[] = [];
  const result = await assertSafeFetchUrl('HTTPS://Example.COM:8443/path?q=1', {
    lookup: async (hostname) => {
      calls.push(hostname);
      return [
        { address: '93.184.216.34', family: 4 },
        { address: '2606:2800:220:1:248:1893:25c8:1946', family: 6 },
      ];
    },
  });
  assert.equal(result.hostname, 'example.com');
  assert.equal(result.url.href, 'https://example.com:8443/path?q=1');
  assert.deepEqual(calls, ['example.com']);
  assert.equal(result.addresses.length, 2);
  assert.deepEqual(result.addresses[0], { address: '93.184.216.34', family: 4 });
  assert.deepEqual(result.addresses[1], {
    address: '2606:2800:220:1:248:1893:25c8:1946',
    family: 6,
  });

  const plainHttp = await assertSafeFetchUrl('http://public.example/', { lookup: publicLookup });
  assert.equal(plainHttp.url.protocol, 'http:');
  assert.equal(plainHttp.hostname, 'public.example');
});

test('assertSafeFetchUrl：IP 字面量直接判断，不调用 DNS lookup', async () => {
  let lookupCalls = 0;
  const lookup = async (): Promise<ResolvedAddress[]> => {
    lookupCalls += 1;
    return [{ address: '8.8.8.8', family: 4 }];
  };

  const ipv4 = await assertSafeFetchUrl('http://8.8.8.8/path', { lookup });
  assert.equal(lookupCalls, 0);
  assert.equal(ipv4.hostname, '8.8.8.8');
  assert.deepEqual(ipv4.addresses, [{ address: '8.8.8.8', family: 4 }]);

  const ipv6 = await assertSafeFetchUrl('https://[2001:4860:4860::8888]/', { lookup });
  assert.equal(lookupCalls, 0);
  assert.equal(ipv6.hostname, '2001:4860:4860::8888');
  assert.equal(ipv6.addresses[0]?.family, 6);
});

test('assertSafeFetchUrl：拒绝非 http(s)、凭证 URL、非法 URL、本机与私有 IP/域名', async () => {
  const cases: Array<[string, RegExp]> = [
    ['ftp://example.com/file', /不支持的 URL 协议/],
    ['file:///etc/passwd', /不支持的 URL 协议/],
    ['data:text/html,hello', /不支持的 URL 协议/],
    ['javascript:alert(1)', /不支持的 URL 协议/],
    ['ws://example.com/', /不支持的 URL 协议/],
    ['not a url', /无效的 URL/],
    ['http://user:pass@example.com/', /用户名或密码/],
    ['https://user@example.com/', /用户名或密码/],
    ['https://:pass@example.com/', /用户名或密码/],
    ['http://@example.com/', /用户名或密码/],
    ['http://localhost/', /本机或本地域名/],
    ['http://LOCALHOST:8080/', /本机或本地域名/],
    ['http://api.localhost/', /本机或本地域名/],
    ['http://localhost./', /本机或本地域名/],
    ['http://printer.local/', /本机或本地域名/],
    ['http://printer.local./', /本机或本地域名/],
    ['http://127.0.0.1/', /拒绝访问本机、内网或保留地址/],
    ['http://10.0.0.1/', /拒绝访问本机、内网或保留地址/],
    ['http://192.168.1.1/', /拒绝访问本机、内网或保留地址/],
    ['http://169.254.169.254/latest/meta-data', /拒绝访问本机、内网或保留地址/],
    ['http://100.64.0.1/', /拒绝访问本机、内网或保留地址/],
    ['http://224.0.0.1/', /拒绝访问本机、内网或保留地址/],
    ['http://[::1]/', /拒绝访问本机、内网或保留地址/],
    ['http://[fc00::1]/', /拒绝访问本机、内网或保留地址/],
    ['http://[fe80::1]/', /拒绝访问本机、内网或保留地址/],
    ['http://[::ffff:127.0.0.1]/', /拒绝访问本机、内网或保留地址/],
    ['http://[2001:db8::1]/', /拒绝访问本机、内网或保留地址/],
  ];

  for (const [url, pattern] of cases) {
    await assert.rejects(assertSafeFetchUrl(url, { lookup: publicLookup }), pattern, url);
  }
});

test('assertSafeFetchUrl：DNS 解析到私有/保留/空结果/失败均拒绝', async () => {
  await assert.rejects(
    assertSafeFetchUrl('https://private.example/', {
      lookup: async () => [{ address: '10.0.0.5', family: 4 }],
    }),
    /非公网地址/,
  );
  await assert.rejects(
    assertSafeFetchUrl('https://mixed.example/', {
      lookup: async () => [
        { address: '93.184.216.34', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ],
    }),
    /非公网地址/,
  );
  await assert.rejects(
    assertSafeFetchUrl('https://v6-private.example/', {
      lookup: async () => [{ address: 'fd00::1', family: 6 }],
    }),
    /非公网地址/,
  );
  await assert.rejects(
    assertSafeFetchUrl('https://empty.example/', { lookup: async () => [] }),
    /解析结果为空/,
  );
  await assert.rejects(
    assertSafeFetchUrl('https://broken.example/', {
      lookup: async () => {
        throw new Error('ENOTFOUND');
      },
    }),
    /域名解析失败/,
  );
});
