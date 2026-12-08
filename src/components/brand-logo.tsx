import Image from "next/image";
import logo from "../../public/brand/logo.png";

/** Selected bookmark-and-module identity, shared by all site headers. */
export function BrandLogo() {
  return <Image src={logo} width={32} height={32} alt="" aria-hidden="true" unoptimized />;
}

export function BrandName() {
  return <span className="brand-name"><span>DeepSeek Harness</span><span>插件推荐</span></span>;
}
