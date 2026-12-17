#!/bin/bash

printf 'Content-Type: text/html; charset=utf-8\r\n'
printf 'Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n'
printf 'X-Frame-Options: SAMEORIGIN\r\n'
printf "Content-Security-Policy: default-src 'self'; style-src 'sha256-Xdl1jVMjRq5fm0yOmmm2cdvkSwBT2fNHHd8SS3DugGs='; frame-ancestors 'self'; object-src 'none'; base-uri 'none'; form-action 'none'\r\n\r\n"
cat /var/packages/synosimpleusbmirror/target/lib/page.html
