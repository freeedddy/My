# import git
#
# repo = git.Repo("https://github.com/igareck/vpn-configs-for-russia")
# content = repo.git.show("BLACK_SS+All_RUS.txt")
# print(content)
import urllib.request, ping3, pathlib

urls = ["https://raw.githubusercontent.com/igareck/vpn-configs-for-russia/refs/heads/main/BLACK_VLESS_RUS_mobile.txt", "https://raw.githubusercontent.com/igareck/vpn-configs-for-russia/refs/heads/main/BLACK_VLESS_RUS.txt", "https://github.com/igareck/vpn-configs-for-russia/raw/refs/heads/main/BLACK_SS_WEAK_DPI_RUS.txt", "https://github.com/igareck/vpn-configs-for-russia/raw/refs/heads/main/BLACK_SS+All_RUS.txt", "https://github.com/igareck/vpn-configs-for-russia/raw/refs/heads/main/Vless-Reality-White-Lists-Rus-Mobile.txt", "https://github.com/igareck/vpn-configs-for-russia/raw/refs/heads/main/WHITE-CIDR-RU-all.txt", "https://github.com/igareck/vpn-configs-for-russia/raw/refs/heads/main/WHITE-CIDR-RU-checked.txt", "https://github.com/igareck/vpn-configs-for-russia/raw/refs/heads/main/WHITE-SNI-RU-all.txt"]

try:
    working_urls = []
    for url in urls:
        with urllib.request.urlopen(url) as response:
            content = response.read().decode('utf-8')
            contact = content.split()
            if contact and contact[0] != "#" and "russia" in contact:
                if ping3.ping(content, timeout=500):
                    working_urls.append(content)
except Exception as e:
    print(f'Ошибка: {e}')

if working_urls:
    print(working_urls)
else:
    print("No working urls")