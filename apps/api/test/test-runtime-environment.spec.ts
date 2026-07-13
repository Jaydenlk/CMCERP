describe("API test runtime environment", () => {
  it("runs every Jest suite with the canonical test environment", () => {
    expect(process.env.NODE_ENV).toBe("test");
    expect(process.env.LLM_PROVIDER).toBe("mock");
  });
});
