"""Migra cópias antigas do catálogo/ícones para o SQLite e a pasta persistente.

Execute primeiro sem --apply para revisar o resumo. Exige um diretório de backup
com gift-tags.json, gift-image-map.json e, opcionalmente, gift-images/.
"""
import argparse
import json
import os
import shutil
import sys
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gifts_catalog as catalog  # noqa: E402


def load_json(path, default):
    if not path.exists():
        return default
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def safe_filename(value):
    name = str(value or "").strip()
    if not name or Path(name).name != name or name in {".", ".."}:
        return ""
    return name


def migrate(legacy_dir, apply=False):
    legacy_dir = Path(legacy_dir).resolve()
    tags = load_json(legacy_dir / "gift-tags.json", [])
    image_map = load_json(legacy_dir / "gift-image-map.json", {})
    if not isinstance(tags, list) or not isinstance(image_map, dict):
        raise ValueError("gift-tags.json deve ser lista e gift-image-map.json deve ser objeto")

    if apply:
        catalog.ensure_schema()
    elif not os.path.isfile(catalog.DB_PATH):
        raise FileNotFoundError(f"Banco existente não encontrado: {catalog.DB_PATH}")
    conn = catalog._conn()
    try:
        current = conn.execute("SELECT name FROM gifts").fetchall()
        known_names = {catalog.norm(row["name"]) for row in current if row["name"]}
    finally:
        conn.close()

    prepared = []
    for item in tags:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        if not name:
            continue
        icon = safe_filename(image_map.get(name))
        prepared.append({
            "name": name,
            "diamond_count": max(0, int(item.get("diamond_count") or 0)),
            "icon_local": icon,
        })
    missing = []
    seen_names = set(known_names)
    for item in prepared:
        key = catalog.norm(item["name"])
        if key in seen_names:
            continue
        seen_names.add(key)
        missing.append(item)

    source_images = legacy_dir / "gift-images"
    image_files = []
    if source_images.is_dir():
        image_files = [item for item in source_images.iterdir()
                       if item.is_file() and item.suffix.lower() in {".webp", ".png", ".jpg", ".jpeg", ".gif"}]
    target_images = Path(catalog.GIFT_IMAGES_DIR)
    to_copy = [item for item in image_files if not (target_images / item.name).exists()]

    print(f"Banco: {catalog.DB_PATH}")
    print(f"Pasta persistente: {target_images}")
    print(f"Presentes legados lidos: {len(prepared)}; novos para importar: {len(missing)}")
    if missing:
        print("Amostra de presentes novos: " + ", ".join(item["name"] for item in missing[:20]))
    print(f"Ícones no backup: {len(image_files)}; novos para copiar: {len(to_copy)}")
    if not apply:
        print("Prévia somente leitura. Revise os números; use --apply para gravar.")
        return {"inserted": 0, "copied": 0, "dry_run": True}

    target_images.mkdir(parents=True, exist_ok=True)
    copied = 0
    for source in to_copy:
        destination = target_images / source.name
        if destination.exists():
            continue
        shutil.copy2(source, destination)
        copied += 1

    conn = catalog._conn()
    try:
        conn.execute("BEGIN IMMEDIATE")
        now = catalog.now_ts()
        inserted = 0
        for item in missing:
            icon = item["icon_local"] if item["icon_local"] and (target_images / item["icon_local"]).exists() else ""
            conn.execute(
                "INSERT INTO gifts(id,name,diamond_count,icon_local,status,first_seen,last_seen) VALUES(NULL,?,?,?,'active',?,?)",
                (item["name"], item["diamond_count"], icon, now, now),
            )
            inserted += 1

        for key, value in image_map.items():
            icon = safe_filename(value)
            if not icon or not (target_images / icon).exists():
                continue
            if str(key).isdigit():
                conn.execute("UPDATE gifts SET icon_local=? WHERE id=? AND (icon_local='' OR icon_local IS NULL)", (icon, str(key)))
            else:
                conn.execute("""UPDATE gifts SET icon_local=? WHERE gid=(
                    SELECT gid FROM gifts WHERE lower(name)=lower(?) AND (icon_local='' OR icon_local IS NULL)
                    ORDER BY diamond_count,gid LIMIT 1)""", (icon, str(key)))
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    print(f"Migração concluída: {inserted} presentes inseridos; {copied} ícones copiados.")
    return {"inserted": inserted, "copied": copied, "dry_run": False}


def main():
    parser = argparse.ArgumentParser(description="Migra catálogo legado de presentes para armazenamento persistente.")
    parser.add_argument("--legacy-dir", required=True, help="Diretório de backup dos arquivos antigos")
    parser.add_argument("--apply", action="store_true", help="Aplica a importação; sem esta opção só mostra a prévia")
    args = parser.parse_args()
    try:
        migrate(args.legacy_dir, apply=args.apply)
    except Exception as error:
        print(f"Migração interrompida ({type(error).__name__}); backup mantido intacto.", file=sys.stderr)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
