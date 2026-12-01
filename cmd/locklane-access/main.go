package main

import (
	"context"
	"encoding/json"
	"flag"
	"log"
	"net"
	"net/http"
	"os"
	"runtime"
	"time"

	"github.com/leoaic0nt3nt/locklane/internal/access"
)

type configuration struct {
	Billing   *access.BillingConfig `json:"billing,omitempty"`
	Gateway   access.Gateway        `json:"gateway"`
	Release   access.Release        `json:"release"`
	Interface string                `json:"interface"`
	ActiveSet string                `json:"active_set"`
}

func main() {
	listen := flag.String("listen", "127.0.0.1:17874", "bind address")
	config := flag.String("config", "", "path to gateway and release JSON")
	db := flag.String("db", "", "private database path")
	cert := flag.String("cert", "", "TLS certificate")
	key := flag.String("key", "", "TLS private key")
	proxy := flag.Bool("behind-local-tls-proxy", false, "allow HTTP behind a TLS proxy only on numeric loopback")
	preview := flag.Bool("preview", false, "use inert peer controller on loopback")
	flag.Parse()
	host, _, err := net.SplitHostPort(*listen)
	if err != nil || *config == "" || *db == "" {
		log.Fatal("listen, config and db are required")
	}
	if (*cert == "") != (*key == "") || (*cert == "" && (!(*preview || *proxy) || !net.ParseIP(host).IsLoopback())) {
		log.Fatal("TLS is required except behind a local TLS proxy or loopback preview")
	}
	if *preview && !net.ParseIP(host).IsLoopback() {
		log.Fatal("preview must bind to loopback")
	}
	raw, err := os.ReadFile(*config)
	if err != nil {
		log.Fatal(err)
	}
	var conf configuration
	if err = json.Unmarshal(raw, &conf); err != nil {
		log.Fatal(err)
	}
	if err = conf.Gateway.Validate(*preview); err != nil {
		log.Fatal(err)
	}
	var peers access.PeerControl = access.PreviewPeers{}
	if !*preview {
		p := access.LinuxPeers{Interface: conf.Interface, Set: conf.ActiveSet}
		if runtime.GOOS != "linux" || !p.Validate() {
			log.Fatal("requires a dedicated Linux WireGuard interface and ipset")
		}
		ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		err = p.Check(ctx)
		cancel()
		if err != nil {
			log.Fatal("provision the dedicated WireGuard forwarding guard: ", err)
		}
		peers = p
	}
	s, err := access.NewService(*db, conf.Gateway, conf.Release, []byte(os.Getenv("LOCKLANE_ACCESS_SECRET")), os.Getenv("LOCKLANE_ADMIN_PASSWORD"), peers)
	if err != nil {
		log.Fatal(err)
	}
	if conf.Billing != nil {
		if err := s.EnableCheckout(*conf.Billing, os.Getenv("LOCKLANE_SHOP_ID"), os.Getenv("LOCKLANE_SHOP_KEY")); err != nil {
			log.Fatal(err)
		}
		go s.RunBilling(context.Background())
	}
	server := &http.Server{Addr: *listen, Handler: s.Handler(), ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 12 * time.Second, WriteTimeout: 25 * time.Second, IdleTimeout: 30 * time.Second}
	log.Printf("Locklane access listening on %s", *listen)
	if *cert != "" {
		log.Fatal(server.ListenAndServeTLS(*cert, *key))
	}
	log.Fatal(server.ListenAndServe())
}
