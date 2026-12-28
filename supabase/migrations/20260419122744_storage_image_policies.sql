-- Allow anon role to read, insert, update objects in the images bucket
CREATE POLICY "allow_anon_select_images" ON storage.objects
  FOR SELECT TO anon
  USING (bucket_id = 'images');

CREATE POLICY "allow_anon_insert_images" ON storage.objects
  FOR INSERT TO anon
  WITH CHECK (bucket_id = 'images');

CREATE POLICY "allow_anon_update_images" ON storage.objects
  FOR UPDATE TO anon
  USING (bucket_id = 'images')
  WITH CHECK (bucket_id = 'images');

CREATE POLICY "allow_authenticated_insert_images" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'images');

CREATE POLICY "allow_authenticated_update_images" ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'images')
  WITH CHECK (bucket_id = 'images');
