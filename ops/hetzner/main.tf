terraform {
  required_version = ">= 1.6"
  required_providers {
    hcloud = {
      source  = "hetznercloud/hcloud"
      version = "~> 1.50"
    }
  }
}

variable "ssh_public_key" { type = string }
variable "admin_cidr" {
  type = string
  validation {
    condition     = can(cidrhost(var.admin_cidr, 0)) && !contains(["0.0.0.0/0", "::/0"], var.admin_cidr)
    error_message = "Use the administrator's network for SSH."
  }
}
variable "slots" {
  type    = number
  default = 1
  validation {
    condition     = floor(var.slots) == var.slots && var.slots >= 1 && var.slots <= 20
    error_message = "Use 1–20 IPs within the account quota."
  }
}
resource "hcloud_ssh_key" "managed" {
  name       = "locklane-managed"
  public_key = var.ssh_public_key
}
resource "hcloud_firewall" "managed" {
  name = "locklane-managed"
  rule {
    direction  = "in"
    protocol   = "tcp"
    port       = "22"
    source_ips = [var.admin_cidr]
  }
  dynamic "rule" {
    for_each = { http = "80", https = "443" }
    content {
      direction  = "in"
      protocol   = "tcp"
      port       = rule.value
      source_ips = ["0.0.0.0/0", "::/0"]
    }
  }
  rule {
    direction  = "in"
    protocol   = "udp"
    port       = "51820"
    source_ips = ["0.0.0.0/0"]
  }
}
resource "hcloud_server" "managed" {
  name               = "locklane-managed"
  image              = "debian-12"
  location           = "hel1"
  server_type        = "cx23"
  ssh_keys           = [hcloud_ssh_key.managed.id]
  firewall_ids       = [hcloud_firewall.managed.id]
  backups            = true
  delete_protection  = true
  rebuild_protection = true
  user_data          = "#cloud-config\nwrite_files:\n  - path: /etc/locklane-dedicated\n    permissions: '0600'\n    content: locklane-managed\n"
}
resource "hcloud_floating_ip" "customer" {
  count             = var.slots
  name              = "locklane-customer-${count.index + 1}"
  type              = "ipv4"
  server_id         = hcloud_server.managed.id
  delete_protection = true
}
output "gateway" {
  value = {
    endpoint = hcloud_server.managed.ipv4_address
    egress   = hcloud_floating_ip.customer[*].ip_address
  }
}
