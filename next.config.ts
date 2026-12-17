import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "export",
  productionBrowserSourceMaps: false,
  compress: true,
  allowedDevOrigins: ["192.168.0.231", "192.168.45.240"],
};

export default nextConfig;
