// `GET /files/:id`（下载/预览字节）—— G56 landing hero 图片上传链路新增，
// 同目录 `../route.ts` 头部注释同一批次补的第二条 `/files` 薄代理。
//
// 与其余 route.ts 不同：真实端点返回的是**二进制文件字节**（`Content-Type`
// 为图片/视频 MIME，非 JSON），不能走 `forwardRealApiResponseBody()`（那个
// 函数假定响应体是 JSON，对二进制内容会 `.json()` 解析失败被吞成 `{}`）。
// 本文件转发原始字节 + 透传 `Content-Type`/`Content-Disposition`。
//
// 权限：真实端点 `@VisibilityScope("SELF")` + 服务层 `canDownload()`——
// 上传者本人恒可见；`entityType`/`entityId` 为 null 时（landing hero 走的
// 正是这条路径，见 DELIVERY 文档"图片上传能力核实"节）非上传者会收到真实
// 403，本层原样转发，不在 BFF 层伪造放宽可见性。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi } from "../../../../lib/real-session";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  try {
    const response = await fetchRealApi(`/files/${id}`);
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      return NextResponse.json(body, { status: response.status });
    }

    const bytes = await response.arrayBuffer();
    const headers = new Headers();
    const contentType = response.headers.get("content-type");
    const contentDisposition = response.headers.get("content-disposition");
    if (contentType) headers.set("Content-Type", contentType);
    if (contentDisposition) headers.set("Content-Disposition", contentDisposition);
    // 预览图片不必每次都重新走一遍鉴权+磁盘读取；uploaded_files 内容不可变
    // （无"替换同一 fileId 的字节"操作），短缓存不会读到过期图。
    headers.set("Cache-Control", "private, max-age=300");

    return new NextResponse(bytes, { status: 200, headers });
  } catch (err) {
    if (err instanceof RealApiError) {
      return NextResponse.json(
        { error: { code: err.code, message: err.message } },
        { status: err.status },
      );
    }
    throw err;
  }
}
