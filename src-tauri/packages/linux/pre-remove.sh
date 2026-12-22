#!/bin/bash
# Package managers run this on an upgrade too: rpm passes how many copies of the package stay, deb
# names the action. Removing the service there would leave the VPN off after every update.
case "${1:-}" in
    upgrade | failed-upgrade | [1-9]*) exit 0 ;;
esac

/usr/bin/clash-verge-service-uninstall
