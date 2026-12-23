"""限制出站连接的实际目标，TLS 仍按原始域名验证。"""

import http.client
import ipaddress
import socket
import ssl

NAT64_PREFIXES = tuple(
    ipaddress.ip_network(prefix) for prefix in ("64:ff9b::/96", "64:ff9b:1::/48")
)


def resolve_public_address(host: str) -> str:
    addresses = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM, proto=socket.IPPROTO_TCP)
    if not addresses:
        raise OSError
    for entry in addresses:
        address = ipaddress.ip_address(entry[4][0])
        if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
            address = address.ipv4_mapped
        if (
            not address.is_global
            or address.is_multicast
            or address.is_reserved
            or isinstance(address, ipaddress.IPv6Address)
            and (
                address.is_site_local
                or address.sixtofour is not None
                or address.teredo is not None
                or any(address in network for network in NAT64_PREFIXES)
            )
        ):
            raise ValueError("目标主机解析到受限地址")
    return str(addresses[0][4][0])


class PinnedHTTPSConnection(http.client.HTTPSConnection):
    def __init__(self, host: str, address: str, timeout: float) -> None:
        super().__init__(host, 443, timeout=timeout)
        self.address = address
        self.tls = ssl.create_default_context()

    def connect(self) -> None:
        # 连接已校验的 IP，TLS 仍验证原域名。连接期间不再次解析域名。
        raw = socket.create_connection((self.address, 443), timeout=self.timeout)
        try:
            self.sock = self.tls.wrap_socket(raw, server_hostname=self.host)
        except BaseException:
            raw.close()
            raise
