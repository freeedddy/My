import urllib.request
from ping3 import ping

urls = ["https://raw.githubusercontent.com/igareck/vpn-configs-for-russia/refs/heads/main/BLACK_VLESS_RUS_mobile.txt", "https://raw.githubusercontent.com/igareck/vpn-configs-for-russia/refs/heads/main/BLACK_VLESS_RUS.txt", "https://github.com/igareck/vpn-configs-for-russia/raw/refs/heads/main/BLACK_SS_WEAK_DPI_RUS.txt", "https://github.com/igareck/vpn-configs-for-russia/raw/refs/heads/main/BLACK_SS+All_RUS.txt", "https://github.com/igareck/vpn-configs-for-russia/raw/refs/heads/main/Vless-Reality-White-Lists-Rus-Mobile.txt", "https://github.com/igareck/vpn-configs-for-russia/raw/refs/heads/main/WHITE-CIDR-RU-all.txt", "https://github.com/igareck/vpn-configs-for-russia/raw/refs/heads/main/WHITE-CIDR-RU-checked.txt", "https://github.com/igareck/vpn-configs-for-russia/raw/refs/heads/main/WHITE-SNI-RU-all.txt"]

try:
    working_urls = []
    for url in urls:
        with urllib.request.urlopen(url, timeout=500) as response:
            # while input("Продолжить?\n") != "y":
            #     print("")
            #     pass
            content = response.read().decode('utf-8')
            for line in content.splitlines():
                if line and len(line.split()) == 1:
                    # if ping(line, timeout=500):
                    working_urls.append(line)
                    # print(contact)
except Exception as e:
    print(f'Ошибка: {e}')
print(*working_urls)
