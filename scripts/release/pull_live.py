#!/usr/bin/env python3
"""Download the live site from its S3 bucket into a local folder: the starting point for patch_bundle.py and the
reference for what is live that upload_site.py compares against. S3 is the source of truth; a local copy is only
a working copy.

    python scripts/release/pull_live.py DEST_DIR [--bucket NAME] [--with-videos]

The lesson videos (hundreds of MB) are skipped unless --with-videos is given; patches never touch them.
Needs the AWS CLI signed in (aws login) to the account that holds the bucket.
"""
import argparse, os, shutil, subprocess, sys


def aws_cli():
    return os.environ.get("AWS_CLI") or shutil.which("aws") or r"C:\Program Files\Amazon\AWSCLIV2\aws.exe"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("dest")
    ap.add_argument("--bucket", default=os.environ.get("SITE_BUCKET", "ai-workboard-423479235237-apse2"))
    ap.add_argument("--region", default=os.environ.get("AWS_REGION", "ap-southeast-2"))
    ap.add_argument("--with-videos", action="store_true")
    args = ap.parse_args()
    if os.path.exists(args.dest) and os.listdir(args.dest):
        sys.exit(f"{args.dest} is not empty; pull into a new folder")
    cmd = [aws_cli(), "s3", "sync", f"s3://{args.bucket}", args.dest, "--region", args.region, "--only-show-errors"]
    if not args.with_videos:
        cmd += ["--exclude", "videos/*"]
    print("pulling", f"s3://{args.bucket}", "->", args.dest, "(videos skipped)" if not args.with_videos else "(with videos)")
    result = subprocess.run(cmd)
    if result.returncode != 0:
        sys.exit("pull failed: is the AWS CLI signed in? (aws login)")
    count = sum(len(files) for _, _, files in os.walk(args.dest))
    print(f"done: {count} files")


if __name__ == "__main__":
    main()
