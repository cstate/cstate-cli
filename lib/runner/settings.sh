#!/bin/sh
# cState server settings, for `cstate server compare`. Read only: it changes nothing on this server.
# It prints names, versions, a fixed list of settings and short hashes. It never prints file contents, keys, logs or environment variables.
# Each line is: item|kind|name|value, or check|text for a setting that cannot work, or note|text for a part that it could not read.
LC_ALL=C; export LC_ALL; PATH=$PATH:/usr/sbin:/sbin:/usr/local/sbin; export PATH; cd /
has() { command -v "$1" >/dev/null 2>&1; }
clean() { printf '%s' "$1" | tr -d '\000-\037|'; }
item() { printf 'item|%s|%s|%s\n' "$1" "$(clean "$2")" "$(clean "$3")"; }
check() { printf 'check|%s\n' "$(clean "$1")"; }
note() { printf 'note|%s\n' "$(clean "$1")"; }
echo 'v|1'
[ "$(id -u)" = 0 ] || note 'The login is not root, so some settings are missing here.'

# The machine
( [ -r /etc/os-release ] && . /etc/os-release; item system 'Operating system' "${PRETTY_NAME:-$(uname -sr)}" )
item machine 'Processors' "$(getconf _NPROCESSORS_ONLN 2>/dev/null)"
[ -r /proc/meminfo ] && awk '/^MemTotal:/{printf "item|machine|Memory|%.0f GB\n", $2/1048576} /^SwapTotal:/{printf "item|machine|Swap|%.0f GB\n", $2/1048576}' /proc/meminfo
zone=$(readlink -f /etc/localtime 2>/dev/null | sed 's|.*/zoneinfo/||; s|^Etc/||'); item system 'Time zone' "$zone"

# Programs, with the version that matters for a move
ver() { printf '%s' "$1" | grep -oE '[0-9]+\.[0-9]+(\.[0-9]+)*' | head -1; }
has nginx && item version nginx "$(ver "$(nginx -v 2>&1)")"
for c in apache2 caddy node redis-server valkey-server mysqld mariadbd docker frankenphp supervisord; do has $c || continue; case $c in apache2) v=$(apache2 -v 2>/dev/null | head -1);; caddy) v=$(caddy version 2>/dev/null);; *) v=$($c --version 2>/dev/null </dev/null | head -1);; esac; item version $c "$(ver "$v")"; done
has php && item version 'php (command line)' "$(php -r 'echo PHP_MAJOR_VERSION.".".PHP_MINOR_VERSION;' 2>/dev/null </dev/null)"
webphp=; for p in $(ls /usr/sbin/php-fpm[0-9]* 2>/dev/null); do systemctl is-active -q "$(basename "$p" | sed -E 's/php-fpm(.*)/php\1-fpm/')" 2>/dev/null && webphp="$webphp ${p#/usr/sbin/php-fpm}"; done
[ -n "$webphp" ] && item version 'php (websites)' "${webphp# }"

# Packages that a person or a panel asked for. No libraries and nothing that every system has. A version inside a name becomes *.
if has apt-mark; then
  apt-mark showmanual 2>/dev/null | sort > /dev/null
  { apt-mark showmanual 2>/dev/null | sed 's/:.*//; s/^/M /'; dpkg-query -W -f='P ${Package} ${Section} ${Priority} ${db:Status-Status}\n' 2>/dev/null; } | awk '$1=="M"{m[$2]=1;next} m[$2] && $5=="installed" && $3 !~ /(^|\/)(libs|oldlibs|kernel|libdevel|debug|localization)$/ && $4 !~ /^(required|important|standard)$/ && $2 !~ /^(linux-|lib|grub|cloud-|initramfs|busybox|.*-keyring$|.*-microcode$|installation-report|.*-base$)/ {n=$2; gsub(/^php[0-9]+\.[0-9]+/,"php*",n); sub(/^postgresql(-client)?-[0-9]+/,"postgresql*",n); if (!s[n]++) print "item|package|" n "|installed"}'
  for h in $(apt-mark showhold 2>/dev/null); do item hold "$h" 'no updates'; done
  item update 'Automatic updates' "$(apt-config dump APT::Periodic::Unattended-Upgrade 2>/dev/null | grep -q '"[1-9]' && echo on || echo off)"
  item update 'Restart after updates' "$(apt-config dump Unattended-Upgrade::Automatic-Reboot 2>/dev/null | grep -qi '"true"' && echo on || echo off)"
else note 'Packages and changed files are compared on Debian and Ubuntu only.'; fi

# PHP: modules of each program, and the size of the pools
if has php; then php -m 2>/dev/null </dev/null | grep -E '^[A-Za-z]' | tr A-Z a-z | sort -u | sed 's/^/item|phpmodule|/; s/$/|loaded/'; fi
for v in $webphp; do
  cat /etc/php/$v/fpm/php-fpm.conf /etc/php/$v/fpm/pool.d/*.conf 2>/dev/null | awk -F= '/^[ \t]*(pm|pm\.max_children|pm\.start_servers|pm\.min_spare_servers|pm\.max_spare_servers|pm\.max_requests|request_terminate_timeout|process_control_timeout|user)[ \t]*=/{gsub(/[ \t]/,"",$1); gsub(/^[ \t]+|[ \t;].*$/,"",$2); print "item|phppool|" $1 "|" $2}' | sort -u
  /usr/sbin/php-fpm$v -i 2>/dev/null </dev/null | awk -F' => ' '$1 ~ /^(memory_limit|upload_max_filesize|post_max_size|max_execution_time|opcache\.enable|opcache\.memory_consumption|opcache\.validate_timestamps|date\.timezone|display_errors)$/ && !s[$1]++ {print "item|phpsetting|" $1 "|" $2}'
  break
done

# What starts with the server, and what watches files or the clock
if [ -d /run/systemd/system ] && has systemctl; then
  systemctl list-unit-files --type=service,path,timer --state=enabled --no-legend --no-pager 2>/dev/null </dev/null | awk '$1 !~ /^(snap|cloud-|systemd-|getty|serial-getty|grub|e2scrub|keyboard|console|dbus|networking|network|sshd-keygen|apparmor|open-|qemu|pollinate|lvm|multipath|blk-|dmesg|finalrd|gpu|ua-|ubuntu|secureboot|thermald|udisks|vgauth|ModemManager|dpkg-db|man-db|fstrim|motd|update-notifier|apport|dm-event)/ {n=$1; sub(/^php[0-9.]+-fpm/,"php*-fpm",n); print n " " $1}' | sort -u | while read -r n u; do item service "$n" "$(s=$(systemctl is-active "$u" 2>/dev/null </dev/null); [ "$s" = failed ] && echo failed || echo 'starts with the server')"; done
  for u in $(systemctl list-unit-files --type=path --state=enabled --no-legend --no-pager 2>/dev/null </dev/null | awk '{print $1}'); do
    systemctl show -p Paths "$u" 2>/dev/null </dev/null | sed -nE 's/^Paths=(\/[^ ]*) .*/\1/p' | while read -r w; do [ -e "$w" ] || [ -L "$w" ] || check "$u waits for $w, and that does not exist."; done; done
fi

# Workers of Supervisor: names and numbers
workers=0
for f in /etc/supervisord.conf /etc/supervisor/supervisord.conf /etc/supervisor/conf.d/*.conf /etc/supervisord.d/*.ini /etc/supervisord.d/*.conf; do [ -r "$f" ] && cat "$f" && echo; done 2>/dev/null | awk '/^[ \t]*\[/{if (p) print "item|worker|" p "|" n " at work"; p=""; if (match($0,/\[(program|fcgi-program):[^]]+/)) {p=substr($0,RSTART+1,RLENGTH-1); sub(/^[^:]*:/,"",p); gsub(/\|/,"",p); n=1}} p && /^[ \t]*numprocs[ \t]*=/{n=$0; sub(/.*=[ \t]*/,"",n); sub(/[^0-9].*/,"",n)} END{if (p) print "item|worker|" p "|" n " at work"}'

# Scheduled work: the file, how many lines run something, and a hash
for f in /etc/crontab /var/spool/cron/crontabs/* /var/spool/cron/*; do [ -f "$f" ] && [ -r "$f" ] || continue; n=$(grep -cE '^[[:space:]]*(@|[0-9*])' "$f"); [ "$n" = 0 ] || item cron "$f" "$n lines ($(grep -E '^[[:space:]]*(@|[0-9*])' "$f" | sha256sum | cut -c1-8))"; done

# Laravel: an app without its schedule or without a worker looks fine and does nothing
apps=$(ls -d /home/*/*/artisan /var/www/*/artisan /var/www/*/current/artisan /srv/*/artisan 2>/dev/null | wc -l | tr -d ' ')
if [ "$apps" != 0 ]; then
  cat /etc/crontab /etc/cron.d/* /var/spool/cron/crontabs/* 2>/dev/null | grep -vE '^[[:space:]]*#' | grep -qE 'schedule:run' || systemctl cat '*.service' 2>/dev/null </dev/null | grep -qE '^Exec.*schedule:(run|work)' || cat /etc/supervisor/conf.d/*.conf 2>/dev/null | grep -q 'schedule:work' || check 'There is a Laravel app, and nothing runs its schedule.'
  cat /etc/supervisor/conf.d/*.conf /etc/supervisord.d/* 2>/dev/null | grep -qE 'queue:(work|listen)|horizon' || systemctl cat '*.service' 2>/dev/null </dev/null | grep -qE '^Exec.*(queue:work|horizon)' || check 'There is a Laravel app, and no worker for its queue.'
fi

# Websites of nginx, with HTTPS or without it. Files that a site includes count too.
if [ -d /etc/nginx/sites-enabled ]; then for f in /etc/nginx/sites-enabled/*; do [ -f "$f" ] || continue; s=$(basename "$f"); [ "$s" = default ] && continue
  if { cat "$f"; for i in $(sed -nE 's/^[[:space:]]*include[[:space:]]+([^;]+);.*/\1/p' "$f"); do case $i in /*) ;; *) i=/etc/nginx/$i;; esac; cat $i 2>/dev/null; done; } | grep -qE '^[[:space:]]*listen[^;#]*(443|ssl)'; then item site "$s" 'with HTTPS'; else item site "$s" 'no HTTPS'; check "The website $s has no HTTPS."; fi; done; fi

# Databases: a fixed list of settings, the names of users, databases and extensions
if id postgres >/dev/null 2>&1 && has psql && [ "$(id -u)" = 0 ]; then
  pg() { d=$1; shift; timeout 15 runuser -u postgres -- psql -XAtq -F'|' -d "$d" -c "$1" 2>/dev/null </dev/null; }
  item version postgresql "$(pg postgres 'show server_version' | cut -d. -f1 | cut -d' ' -f1)"
  pgzone=$(pg postgres 'show timezone'); item postgres 'timezone' "$pgzone"
  pg postgres "select 'item|postgres|'||name||'|'||current_setting(name) from pg_settings where name in ('listen_addresses','shared_buffers','effective_cache_size','work_mem','maintenance_work_mem','max_connections','max_wal_size','password_encryption','random_page_cost','max_parallel_workers_per_gather') order by name"
  pg postgres "select 'item|pguser|'||rolname||'|exists' from pg_roles where rolcanlogin order by 1"
  pg postgres "select 'item|pguser|'||coalesce(r.rolname,'all users')||' in '||coalesce(d.datname,'all databases')||'|'||array_to_string(array(select x from unnest(setconfig) x where x ~* '^(timezone|search_path|statement_timeout|lock_timeout|idle_in_transaction_session_timeout|work_mem)='),', ') from pg_db_role_setting s left join pg_roles r on r.oid=s.setrole left join pg_database d on d.oid=s.setdatabase"
  for d in $(pg postgres "select datname from pg_database where not datistemplate and datname <> 'postgres'"); do item database "$d" "$(pg "$d" "select coalesce(string_agg(extname, ', ' order by extname),'') from pg_extension where extname <> 'plpgsql'" | sed 's/^$/no extensions/; s/^\([^n]\)/with \1/')"; done
  [ -n "$pgzone" ] && [ "${pgzone#Etc/}" != "$zone" ] && check "The clock of the server is in $zone, and PostgreSQL works in $pgzone."
fi
if has redis-cli; then for k in maxmemory maxmemory-policy appendonly stop-writes-on-bgsave-error save bind; do v=$(timeout 5 redis-cli config get $k 2>/dev/null </dev/null | sed -n 2p); [ -n "$v" ] && item redis $k "$v"; done; fi

# Who can come in: SSH, the firewall, and programs that answer
has sshd && sshd -T 2>/dev/null | awk '/^(port|passwordauthentication|permitrootlogin|kbdinteractiveauthentication|x11forwarding|maxauthtries|allowtcpforwarding|allowagentforwarding|maxsessions|logingracetime|clientaliveinterval) /{print "item|ssh|" $1 "|" $2}'
wall=; if has ufw; then wall=$(ufw status 2>/dev/null | head -1 | cut -d' ' -f2); item firewall ufw "$wall"; ufw status 2>/dev/null | awk '/ALLOW/ && !/\(v6\)/{sub(/ +#.*/,""); split($0,a,/ +ALLOW( IN)? +/); gsub(/ +$/,"",a[1]); gsub(/ +$/,"",a[2]); c[a[1]]++; f[a[1]]=a[2]} END{for (p in c) print "item|firewall|open " p "|" (c[p]>1 ? "from " c[p] " addresses" : "from " f[p])}'; fi
if has fail2ban-client; then for j in $(timeout 10 fail2ban-client status 2>/dev/null </dev/null | sed -n 's/.*Jail list:[[:space:]]*//p' | tr -d ','); do item ban "$j" "$(fail2ban-client get "$j" maxretry 2>/dev/null) tries, $(fail2ban-client get "$j" bantime 2>/dev/null) seconds"; done; fi
if has ss; then ss -H -tlnp 2>/dev/null | awk '{a=$4; p=a; sub(/.*:/,"",p); sub(/:[^:]*$/,"",a); w=$6; if (w !~ /\(\("/) w="?"; else {sub(/.*\(\("/,"",w); sub(/".*/,"",w)} sub(/^php-fpm.*/,"php-fpm",w); loc=(a ~ /^(127\.|\[::1\]|\[::ffff:127\.)/); k=w " on port " p; if (p < 32768) {if (!(k in s)) s[k]="only this server"; if (!loc) s[k]="all addresses"}} END{for (k in s) print "item|listen|" k "|" s[k]}'
  if [ "$wall" != active ] && ! { has nft && nft list ruleset 2>/dev/null | grep -q 'hook input'; }; then ss -H -tlnp 2>/dev/null | awk '$4 ~ /^(0\.0\.0\.0|\[::\]|\*):(5432|3306|6379|11211|27017|9200)$/{p=$4; sub(/.*:/,"",p); if (!s[p]++) print "check|Port " p " of a database is open to the internet, and no firewall is on."}'; fi; fi
getent passwd 2>/dev/null | awk -F: '($3 >= 1000 || $3 == 0) && $7 !~ /(nologin|false|sync|halt|shutdown)$/ {print "item|login|" $1 "|can log in"}'

# Files that no package owns, and files of packages that somebody changed. A path, and a hash of the content.
if has dpkg-query; then
  tidy() { sed -E 's#^/etc/php/[0-9.]+/#/etc/php/*/#; s#^/etc/postgresql/[0-9]+/#/etc/postgresql/*/#; s#/php[0-9.]+-fpm\.service#/php*-fpm.service#'; }
  skip='/(ssl/certs|alternatives|rc[0-9S]\.d|letsencrypt|console-setup|apparmor\.d|fonts|dictionaries-common|mail|selinux|cloud|initramfs-tools|terminfo|cni|lighttpd|X11|dpkg|libpaper\.d|ld\.so\.conf\.d)/|\.target\.wants/|\.requires/|(~|-|\.bak|\.orig|\.old|\.ucf-dist|\.dpkg-[a-z]+|\.lock|\.cache|\.db)$|/etc/(machine-id|hostname|hosts|fstab|passwd|shadow|g?shadow|group|sub[gu]id|resolv\.conf|locale\.gen|locale\.conf|localtime|timezone|mtab|adjtime|crypttab|\.updated|vconsole\.conf|kernel-img\.conf|default/(grub|keyboard|console-setup|locale)|modules|environment|crontab|ca-certificates\.conf|inputrc|hosts\.(allow|deny)|aliases|apt/apt\.conf|os-release|network/.*|netplan/.*|snmp/.*|ssh/ssh_host_.*|ssl/private/.*)$|/(node_modules|__pycache__|man|share/fonts|sites-enabled|sites-available|nginx/ssl)/|dhparam'
  own=$(cat /var/lib/dpkg/info/*.list 2>/dev/null; dpkg-query -W -f='${Conffiles}\n' 2>/dev/null | awk 'NF>=2{print $1}')
  { printf '%s\n' "$own" | sed 's/^/O /'; find /etc /usr/local -xdev -type f -size +0 2>/dev/null | sed 's/^/F /'; } | awk '{t=$1; sub(/^. /,"")} t=="O"{o[$0]=1;next} !($0 in o)' | grep -vE "$skip" | tr '\n' '\0' | xargs -0 -r sha256sum 2>/dev/null | awk '{h=substr($1,1,12); sub(/^[^ ]+ +/,""); gsub(/\|/,""); print $0 "|" h}' | tidy | sort -u | sed 's/^/item|file|/'
  dpkg-query -W -f='${Conffiles}\n' 2>/dev/null | awk 'NF==2 && $2 ~ /^[0-9a-f]+$/ {print $2 "  " $1}' | md5sum -c 2>/dev/null | sed -nE 's/^(.*): FAILED$/\1/p' | grep -vE '^/etc/(crontab|issue.*|motd)$' | while read -r f; do [ -r "$f" ] && printf '%s|%s\n' "$f" "$(sha256sum "$f" | cut -c1-12)"; done | tidy | sed 's/^/item|changed|/'
fi
# Keys and settings of people: names only
for h in /home/*; do [ -d "$h" ] || continue; for f in "$h"/.ssh/* "$h"/.config/*; do [ -e "$f" ] || continue; case ${f##*/} in authorized_keys*|known_hosts*|environment|psysh|composer|configstore|htop|git) continue;; esac; item personal "$f" 'exists'; done; done
echo end
