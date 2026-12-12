import Image from "next/image";
import Link from "next/link";
import styles from "./Brand.module.css";

const basePath = process.env.NEXT_PUBLIC_BASE_PATH?.replace(/\/$/, "") ?? "";

export function Brand({ compact = false, mobile = false }: { compact?: boolean; mobile?: boolean }) {
  return (
    <Link href="/" aria-label="ANMOK 홈" title="ANMOK" className={mobile ? styles.mobile : compact ? styles.mark : styles.brand}>
      <Image src={`${basePath}/icon.svg`} alt="" width={32} height={32} unoptimized />
      {!compact && <strong>ANMOK</strong>}
      {!compact && !mobile && <span>AI 페르소나 A/B 테스트</span>}
    </Link>
  );
}
